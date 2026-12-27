package main

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	defaultGrace       = 6 * time.Second
	defaultOfferTTL    = 10 * time.Minute
	defaultAcceptedTTL = 24 * time.Hour
	defaultMaxConns    = 64
	maxOffers          = 512
	maxFileBytes       = int64(100) << 30 // 100 GiB; bytes never touch the router
	maxTextBytes       = int64(1) << 20   // 1 MiB
	maxSignalBytes     = 64 << 10
	wsPingPeriod       = 20 * time.Second
	wsPongWait         = 50 * time.Second
)

var (
	idPattern     = regexp.MustCompile(`^[0-9a-f]{16,40}$`)
	reasonPattern = regexp.MustCompile(`^[a-z_]{1,32}$`)
)

type Device struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Offer struct {
	ID        string `json:"id"`
	From      string `json:"from,omitempty"`
	To        string `json:"to"`
	FromName  string `json:"fromName,omitempty"`
	ToName    string `json:"toName,omitempty"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	State     string `json:"state,omitempty"`
	CreatedAt int64  `json:"createdAt,omitempty"`
	UpdatedAt int64  `json:"updatedAt,omitempty"`
}

type serverMessage struct {
	Type    string          `json:"type"`
	You     *Device         `json:"you,omitempty"`
	Devices []Device        `json:"devices,omitempty"`
	Offers  []*Offer        `json:"offers,omitempty"`
	Offer   *Offer          `json:"offer,omitempty"`
	OfferID string          `json:"offerId,omitempty"`
	From    string          `json:"from,omitempty"`
	By      string          `json:"by,omitempty"`
	Reason  string          `json:"reason,omitempty"`
	Signal  json.RawMessage `json:"signal,omitempty"`
	Code    string          `json:"code,omitempty"`
}

type incomingMessage struct {
	Type    string          `json:"type"`
	ID      string          `json:"id,omitempty"`
	Session string          `json:"session,omitempty"`
	Name    string          `json:"name,omitempty"`
	OfferID string          `json:"offerId,omitempty"`
	Offer   *Offer          `json:"offer,omitempty"`
	Signal  json.RawMessage `json:"signal,omitempty"`
	Reason  string          `json:"reason,omitempty"`
}

type Client struct {
	hub     *Hub
	ws      *wsConn
	id      string
	session string
	name    string
	send    chan []byte
	closed  bool // guarded by hub.mu
	closeS  sync.Once
}

func newClient(h *Hub, ws *wsConn) *Client {
	return &Client{hub: h, ws: ws, send: make(chan []byte, 128)}
}

func (c *Client) writeLoop() {
	ticker := time.NewTicker(wsPingPeriod)
	defer ticker.Stop()
	for {
		select {
		case data, ok := <-c.send:
			if !ok {
				c.ws.closeNow()
				return
			}
			if err := c.ws.writeJSON(data); err != nil {
				c.ws.closeNow()
				return
			}
		case <-ticker.C:
			if err := c.ws.writeFrame(wsPing, nil); err != nil {
				c.ws.closeNow()
				return
			}
		}
	}
}

type Hub struct {
	mu          sync.Mutex
	clients     map[string]*Client
	offers      map[string]*Offer
	grace       time.Duration
	offerTTL    time.Duration
	acceptedTTL time.Duration
	maxConns    int
}

func NewHub(grace, offerTTL, acceptedTTL time.Duration, maxConns int) *Hub {
	if grace <= 0 {
		grace = defaultGrace
	}
	if offerTTL <= 0 {
		offerTTL = defaultOfferTTL
	}
	if acceptedTTL <= 0 {
		acceptedTTL = defaultAcceptedTTL
	}
	if maxConns <= 0 {
		maxConns = defaultMaxConns
	}
	return &Hub{
		clients:     make(map[string]*Client),
		offers:      make(map[string]*Offer),
		grace:       grace,
		offerTTL:    offerTTL,
		acceptedTTL: acceptedTTL,
		maxConns:    maxConns,
	}
}

func encodeJSON(v any) []byte {
	data, err := json.Marshal(v)
	if err != nil {
		// All outbound values are plain structs, slices and validated raw JSON.
		return []byte(`{"type":"error","code":"internal"}`)
	}
	return data
}

func (h *Hub) queueRawLocked(c *Client, data []byte) bool {
	if c == nil || c.closed {
		return false
	}
	select {
	case c.send <- data:
		return true
	default:
		return false
	}
}

func (h *Hub) sendLocked(c *Client, msg serverMessage) bool {
	return h.queueRawLocked(c, encodeJSON(msg))
}

func (h *Hub) sendErrorLocked(c *Client, code, offerID string) {
	h.sendLocked(c, serverMessage{Type: "error", Code: code, OfferID: offerID})
}

func (c *Client) closeSend() {
	c.closeS.Do(func() { close(c.send) })
}

func validName(raw string) (string, bool) {
	name := strings.TrimSpace(raw)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 32 {
		return "", false
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", false
		}
	}
	return name, true
}

func validOfferName(raw, kind string) (string, bool) {
	name := strings.TrimSpace(raw)
	if name == "" || !utf8.ValidString(name) {
		return "", false
	}
	limit := 255
	if kind == "text" {
		limit = 80
	}
	if utf8.RuneCountInString(name) > limit {
		return "", false
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", false
		}
	}
	return name, true
}

func (h *Hub) connectedLocked(id string) bool {
	c := h.clients[id]
	return c != nil && !c.closed
}

func (h *Hub) devicesLocked() []Device {
	devices := make([]Device, 0, len(h.clients))
	for _, c := range h.clients {
		devices = append(devices, Device{ID: c.id, Name: c.name})
	}
	sort.Slice(devices, func(i, j int) bool {
		a := strings.ToLower(devices[i].Name)
		b := strings.ToLower(devices[j].Name)
		if a == b {
			return devices[i].ID < devices[j].ID
		}
		return a < b
	})
	return devices
}

func (h *Hub) offersForLocked(id string) []*Offer {
	out := make([]*Offer, 0, 4)
	for _, o := range h.offers {
		if o.From == id || o.To == id {
			cp := *o
			out = append(out, &cp)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt == out[j].CreatedAt {
			return out[i].ID < out[j].ID
		}
		return out[i].CreatedAt < out[j].CreatedAt
	})
	return out
}

func (h *Hub) broadcastPresenceLocked() {
	msg := serverMessage{Type: "presence", Devices: h.devicesLocked()}
	data := encodeJSON(msg)
	for _, c := range h.clients {
		if !c.closed {
			h.queueRawLocked(c, data)
		}
	}
}

func (h *Hub) cancelOfferLocked(o *Offer, by, reason string) {
	delete(h.offers, o.ID)
	msg := serverMessage{Type: "cancelled", OfferID: o.ID, By: by, Reason: reason}
	data := encodeJSON(msg)
	if c := h.clients[o.From]; c != nil {
		h.queueRawLocked(c, data)
	}
	if c := h.clients[o.To]; c != nil {
		h.queueRawLocked(c, data)
	}
}

// cancelOffersForLocked drops every offer involving a device and notifies the
// other participant. It is used when a device leaves for good or a page is
// replaced by a second tab with a different session.
func (h *Hub) cancelOffersForLocked(id, reason string) {
	for _, o := range h.offers {
		if o.From == id || o.To == id {
			h.cancelOfferLocked(o, id, reason)
		}
	}
}

func (h *Hub) register(c *Client, id, session, name string) (*Client, string) {
	h.mu.Lock()
	defer h.mu.Unlock()

	old := h.clients[id]
	if old == nil && h.activeCountLocked() >= h.maxConns {
		return nil, "server_full"
	}
	if old != nil {
		old.closed = true
		if old.session != session {
			h.cancelOffersForLocked(id, "peer_replaced")
		}
	}

	c.id = id
	c.session = session
	c.name = name
	c.closed = false
	h.clients[id] = c

	welcome := serverMessage{
		Type:    "welcome",
		You:     &Device{ID: id, Name: name},
		Devices: h.devicesLocked(),
		Offers:  h.offersForLocked(id),
	}
	h.sendLocked(c, welcome)
	h.broadcastPresenceLocked()
	return old, ""
}

func (h *Hub) activeCountLocked() int {
	n := 0
	for _, c := range h.clients {
		if !c.closed {
			n++
		}
	}
	return n
}

// disconnect is called when a WebSocket read loop ends. The device stays in
// the presence list for a short grace period so a page refresh or a brief
// network blip can resume the same session without cancelling transfers.
func (h *Hub) disconnect(c *Client) {
	h.mu.Lock()
	current := c.id != "" && h.clients[c.id] == c
	if !current {
		c.closed = true
		c.closeSend()
		h.mu.Unlock()
		return
	}
	if c.closed {
		h.mu.Unlock()
		return
	}
	c.closed = true
	c.closeSend()
	id := c.id
	h.mu.Unlock()

	time.AfterFunc(h.grace, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.clients[id] != c || !c.closed {
			return
		}
		delete(h.clients, id)
		h.cancelOffersForLocked(id, "peer_offline")
		h.broadcastPresenceLocked()
	})
}

func (h *Hub) handleRenameLocked(c *Client, raw string) {
	name, ok := validName(raw)
	if !ok {
		h.sendErrorLocked(c, "bad_name", "")
		return
	}
	if c.name == name {
		return
	}
	c.name = name
	h.broadcastPresenceLocked()
}

func (h *Hub) handleOfferLocked(c *Client, in *Offer) {
	if in == nil {
		h.sendErrorLocked(c, "bad_offer", "")
		return
	}
	id := in.ID
	if !idPattern.MatchString(id) || !idPattern.MatchString(in.To) || in.To == c.id {
		h.sendErrorLocked(c, "bad_offer", id)
		return
	}
	if _, exists := h.offers[id]; exists {
		h.sendErrorLocked(c, "duplicate_offer", id)
		return
	}
	if !h.connectedLocked(in.To) {
		h.sendErrorLocked(c, "recipient_offline", id)
		return
	}
	if len(h.offers) >= maxOffers {
		h.sendErrorLocked(c, "busy", id)
		return
	}
	if in.Size < 0 {
		h.sendErrorLocked(c, "bad_offer", id)
		return
	}
	switch in.Kind {
	case "file":
		if in.Size > maxFileBytes {
			h.sendErrorLocked(c, "too_large", id)
			return
		}
	case "text":
		if in.Size <= 0 || in.Size > maxTextBytes {
			h.sendErrorLocked(c, "bad_offer", id)
			return
		}
	default:
		h.sendErrorLocked(c, "bad_offer", id)
		return
	}
	name, ok := validOfferName(in.Name, in.Kind)
	if !ok {
		h.sendErrorLocked(c, "bad_offer_name", id)
		return
	}
	target := h.clients[in.To]
	now := time.Now().Unix()
	o := &Offer{
		ID:        id,
		From:      c.id,
		To:        in.To,
		FromName:  c.name,
		ToName:    target.name,
		Kind:      in.Kind,
		Name:      name,
		Size:      in.Size,
		State:     "pending",
		CreatedAt: now,
		UpdatedAt: now,
	}
	h.offers[id] = o
	if !h.sendLocked(target, serverMessage{Type: "offer", Offer: o}) {
		delete(h.offers, id)
		h.sendErrorLocked(c, "recipient_offline", id)
		return
	}
	if !h.sendLocked(c, serverMessage{Type: "offerSent", Offer: o}) {
		delete(h.offers, id)
		h.cancelOfferLocked(o, c.id, "peer_offline")
	}
}

func (h *Hub) requireOfferLocked(c *Client, id string, targetOnly bool) (*Offer, string) {
	o := h.offers[id]
	if o == nil {
		return nil, "not_found"
	}
	if targetOnly {
		if o.To != c.id {
			return nil, "forbidden"
		}
	} else if o.From != c.id && o.To != c.id {
		return nil, "forbidden"
	}
	return o, ""
}

func (h *Hub) handleAcceptLocked(c *Client, id string) {
	o, code := h.requireOfferLocked(c, id, true)
	if code != "" {
		h.sendErrorLocked(c, code, id)
		return
	}
	if o.State != "pending" {
		h.sendErrorLocked(c, "invalid_state", id)
		return
	}
	if !h.connectedLocked(o.From) {
		delete(h.offers, id)
		h.sendLocked(c, serverMessage{Type: "cancelled", OfferID: id, By: o.From, Reason: "peer_offline"})
		return
	}
	o.State = "accepted"
	o.UpdatedAt = time.Now().Unix()
	msg := serverMessage{Type: "accepted", OfferID: id}
	h.sendLocked(c, msg)
	if sender := h.clients[o.From]; sender != nil {
		if !h.sendLocked(sender, msg) {
			// The sender disappeared while queued. Tear the offer down.
			delete(h.offers, id)
			h.sendLocked(c, serverMessage{Type: "cancelled", OfferID: id, By: o.From, Reason: "peer_offline"})
		}
	}
}

func (h *Hub) handleDeclineLocked(c *Client, id string) {
	o, code := h.requireOfferLocked(c, id, true)
	if code != "" {
		h.sendErrorLocked(c, code, id)
		return
	}
	if o.State != "pending" {
		h.sendErrorLocked(c, "invalid_state", id)
		return
	}
	delete(h.offers, id)
	msg := serverMessage{Type: "declined", OfferID: id}
	if sender := h.clients[o.From]; sender != nil {
		h.sendLocked(sender, msg)
	}
	h.sendLocked(c, msg)
}

func (h *Hub) handleSignalLocked(c *Client, msg *incomingMessage) {
	id := msg.OfferID
	o, code := h.requireOfferLocked(c, id, false)
	if code != "" {
		h.sendErrorLocked(c, code, id)
		return
	}
	if o.State != "accepted" {
		h.sendErrorLocked(c, "invalid_state", id)
		return
	}
	if len(msg.Signal) == 0 || len(msg.Signal) > maxSignalBytes || !json.Valid(msg.Signal) {
		h.sendErrorLocked(c, "bad_signal", id)
		return
	}
	otherID := o.From
	if c.id == o.From {
		otherID = o.To
	}
	other := h.clients[otherID]
	if other == nil || !h.sendLocked(other, serverMessage{Type: "signal", OfferID: id, From: c.id, Signal: msg.Signal}) {
		h.sendErrorLocked(c, "peer_offline", id)
	}
}

func (h *Hub) handleCancelLocked(c *Client, id, reason string) {
	o, code := h.requireOfferLocked(c, id, false)
	if code != "" {
		h.sendErrorLocked(c, code, id)
		return
	}
	if !reasonPattern.MatchString(reason) {
		reason = "user"
	}
	h.cancelOfferLocked(o, c.id, reason)
}

func (h *Hub) handleDoneLocked(c *Client, id string) {
	o, code := h.requireOfferLocked(c, id, false)
	if code != "" {
		h.sendErrorLocked(c, code, id)
		return
	}
	if o.State != "accepted" {
		h.sendErrorLocked(c, "invalid_state", id)
		return
	}
	delete(h.offers, id)
	msg := serverMessage{Type: "completed", OfferID: id}
	if sender := h.clients[o.From]; sender != nil {
		h.sendLocked(sender, msg)
	}
	if target := h.clients[o.To]; target != nil && target != c {
		h.sendLocked(target, msg)
	}
}

func (h *Hub) handleMessage(c *Client, msg *incomingMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if c.id == "" || h.clients[c.id] != c || c.closed {
		return
	}
	switch msg.Type {
	case "rename":
		h.handleRenameLocked(c, msg.Name)
	case "offer":
		h.handleOfferLocked(c, msg.Offer)
	case "accept":
		h.handleAcceptLocked(c, msg.OfferID)
	case "decline":
		h.handleDeclineLocked(c, msg.OfferID)
	case "signal":
		h.handleSignalLocked(c, msg)
	case "cancel":
		h.handleCancelLocked(c, msg.OfferID, msg.Reason)
	case "done":
		h.handleDoneLocked(c, msg.OfferID)
	case "hello":
		h.sendErrorLocked(c, "already_ready", "")
	default:
		h.sendErrorLocked(c, "unknown_type", msg.OfferID)
	}
}

func (h *Hub) canAccept() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.activeCountLocked() < h.maxConns
}

// Stats returns a tiny, payload-free summary for the /healthz endpoint used by
// the lans management command.
func (h *Hub) Stats() (connections, online, pending, accepted int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, c := range h.clients {
		if !c.closed {
			connections++
		}
	}
	online = len(h.clients)
	for _, o := range h.offers {
		switch o.State {
		case "pending":
			pending++
		case "accepted":
			accepted++
		}
	}
	return connections, online, pending, accepted
}

func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request) {
	if !sameOriginWS(r) {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	if !h.canAccept() {
		http.Error(w, "too many connections", http.StatusServiceUnavailable)
		return
	}
	ws, err := upgradeWS(w, r)
	if err != nil {
		if !strings.Contains(err.Error(), "hijacked") {
			http.Error(w, err.Error(), http.StatusBadRequest)
		}
		return
	}
	c := newClient(h, ws)
	go c.writeLoop()
	h.runConn(c)
}

func (h *Hub) runConn(c *Client) {
	defer func() {
		c.ws.closeNow()
		h.disconnect(c)
	}()

	authed := false
	c.ws.idleTimeout = 10 * time.Second
	for {
		op, data, err := c.ws.readMessage()
		if err != nil {
			if err == errWSTooLarge {
				c.ws.closeWithCode(1009, "message too large")
			} else if err == errWSProtocol {
				c.ws.closeWithCode(1002, "protocol error")
			}
			return
		}
		if op != wsText {
			continue
		}
		var msg incomingMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			if !authed {
				return
			}
			h.mu.Lock()
			h.sendErrorLocked(c, "bad_message", "")
			h.mu.Unlock()
			continue
		}
		if !authed {
			if msg.Type != "hello" {
				h.mu.Lock()
				h.sendErrorLocked(c, "expected_hello", "")
				h.mu.Unlock()
				return
			}
			if !idPattern.MatchString(msg.ID) || !idPattern.MatchString(msg.Session) {
				h.mu.Lock()
				h.sendErrorLocked(c, "bad_hello", "")
				h.mu.Unlock()
				return
			}
			name, ok := validName(msg.Name)
			if !ok {
				h.mu.Lock()
				h.sendErrorLocked(c, "bad_name", "")
				h.mu.Unlock()
				return
			}
			old, code := h.register(c, msg.ID, msg.Session, name)
			if code != "" {
				h.mu.Lock()
				h.sendErrorLocked(c, code, "")
				h.mu.Unlock()
				return
			}
			if old != nil && old != c {
				old.ws.closeWithCode(4001, "replaced")
			}
			authed = true
			c.ws.idleTimeout = wsPongWait
			continue
		}
		h.handleMessage(c, &msg)
	}
}

// expireLoop is the only background work the signaling server performs. It
// only touches tiny in-memory offer records, never file data.
func (h *Hub) expireLoop(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			h.mu.Lock()
			for _, o := range h.offers {
				expired := false
				if o.State == "pending" && now.Sub(time.Unix(o.CreatedAt, 0)) > h.offerTTL {
					expired = true
				}
				if o.State == "accepted" && now.Sub(time.Unix(o.UpdatedAt, 0)) > h.acceptedTTL {
					expired = true
				}
				if expired {
					h.cancelOfferLocked(o, "server", "server_timeout")
				}
			}
			h.mu.Unlock()
		}
	}
}
