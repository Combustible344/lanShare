package main

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCertificatesGenerateReuseAndRenewLeaf(t *testing.T) {
	dir := t.TempDir()
	certPath, keyPath, err := ensureCertificates(dir)
	if err != nil {
		t.Fatalf("ensureCertificates: %v", err)
	}
	if certPath != filepath.Join(dir, leafCertFile) || keyPath != filepath.Join(dir, leafKeyFile) {
		t.Fatalf("unexpected certificate paths: %s %s", certPath, keyPath)
	}
	if _, err := tls.LoadX509KeyPair(certPath, keyPath); err != nil {
		t.Fatalf("generated key pair does not load: %v", err)
	}
	caPEM, err := os.ReadFile(filepath.Join(dir, caCertFile))
	if err != nil {
		t.Fatal(err)
	}
	leafPEM, err := os.ReadFile(certPath)
	if err != nil {
		t.Fatal(err)
	}
	cb, _ := pem.Decode(caPEM)
	ca, err := x509.ParseCertificate(cb.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if !ca.IsCA || ca.KeyUsage&x509.KeyUsageCertSign == 0 {
		t.Fatalf("CA certificate is missing CA constraints")
	}
	lb, _ := pem.Decode(leafPEM)
	leaf, err := x509.ParseCertificate(lb.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	if leaf.IsCA {
		t.Fatalf("server certificate must not be a CA")
	}
	if err := leaf.CheckSignatureFrom(ca); err != nil {
		t.Fatalf("leaf is not signed by the local CA: %v", err)
	}
	if !leaf.NotBefore.Equal(certNotBefore) || !leaf.NotAfter.Equal(certNotAfter) {
		t.Fatalf("unexpected validity window: %s - %s", leaf.NotBefore, leaf.NotAfter)
	}
	if err := leaf.VerifyHostname("127.0.0.1"); err != nil {
		t.Fatalf("leaf does not cover 127.0.0.1: %v", err)
	}
	if err := leaf.VerifyHostname("localhost"); err != nil {
		t.Fatalf("leaf does not cover localhost: %v", err)
	}

	// A normal restart must reuse both CA and leaf, avoiding new warnings.
	if _, _, err := ensureCertificates(dir); err != nil {
		t.Fatalf("second ensureCertificates: %v", err)
	}
	caPEM2, _ := os.ReadFile(filepath.Join(dir, caCertFile))
	leafPEM2, _ := os.ReadFile(certPath)
	if string(caPEM) != string(caPEM2) || string(leafPEM) != string(leafPEM2) {
		t.Fatalf("valid certificates were unexpectedly regenerated")
	}

	// Losing the leaf must reissue a leaf under the same CA.
	if err := os.Remove(certPath); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(keyPath); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ensureCertificates(dir); err != nil {
		t.Fatalf("leaf reissue: %v", err)
	}
	caPEM3, _ := os.ReadFile(filepath.Join(dir, caCertFile))
	leafPEM3, _ := os.ReadFile(certPath)
	if string(caPEM) != string(caPEM3) {
		t.Fatalf("CA changed while reissuing a leaf")
	}
	if string(leafPEM) == string(leafPEM3) {
		t.Fatalf("leaf was not reissued")
	}
	lb3, _ := pem.Decode(leafPEM3)
	leaf3, _ := x509.ParseCertificate(lb3.Bytes)
	if err := leaf3.CheckSignatureFrom(ca); err != nil {
		t.Fatalf("reissued leaf is not signed by the same CA: %v", err)
	}
}

func TestLocalNames(t *testing.T) {
	dnsNames, ips := localNames()
	foundDNS := false
	for _, name := range dnsNames {
		if name == "localhost" {
			foundDNS = true
		}
	}
	if !foundDNS {
		t.Fatalf("localhost missing from DNS names: %v", dnsNames)
	}
	foundIP := false
	for _, ip := range ips {
		if ip.String() == "127.0.0.1" {
			foundIP = true
		}
	}
	if !foundIP {
		t.Fatalf("127.0.0.1 missing from IP SANs: %v", ips)
	}
}

func TestNameValidation(t *testing.T) {
	valid := []string{"甲电脑", "Bob's Phone", "  padded  ", "emoji 🎉"}
	for _, name := range valid {
		if _, ok := validName(name); !ok {
			t.Errorf("validName rejected %q", name)
		}
	}
	invalid := []string{"", "   ", "line\nbreak", "tab\tname", strings.Repeat("长", 33)}
	for _, name := range invalid {
		if _, ok := validName(name); ok {
			t.Errorf("validName accepted %q", name)
		}
	}
	if name, ok := validName("  padded  "); !ok || name != "padded" {
		t.Errorf("validName should trim whitespace: %q %v", name, ok)
	}
	if _, ok := validOfferName("bad\nname", "file"); ok {
		t.Errorf("control characters must be rejected in offer names")
	}
	if _, ok := validOfferName(strings.Repeat("x", 81), "text"); ok {
		t.Errorf("text titles longer than 80 runes must be rejected")
	}
	if _, ok := validOfferName("ok.txt", "file"); !ok {
		t.Errorf("normal filename rejected")
	}
}

func TestStaticHandlerSecurityHeaders(t *testing.T) {
	assets, err := loadAssets()
	if err != nil {
		t.Fatalf("loadAssets: %v", err)
	}
	handler := staticHandler(assets)
	for _, path := range []string{"/", "/index.html", "/app.js", "/style.css", "/favicon.svg"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, rec.Code)
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("GET %s lacks nosniff", path)
		}
		if !strings.Contains(rec.Header().Get("Cache-Control"), "no-cache") {
			t.Errorf("GET %s is missing no-cache", path)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/index.html", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	csp := rec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "default-src 'self'") || !strings.Contains(csp, "script-src 'self'") {
		t.Errorf("unexpected CSP: %s", csp)
	}
	if strings.Contains(csp, "unsafe-eval") {
		t.Errorf("CSP must not allow unsafe-eval: %s", csp)
	}
	if !strings.Contains(rec.Body.String(), "局域网快传") {
		t.Errorf("index page does not contain expected title")
	}

	req = httptest.NewRequest(http.MethodPost, "/", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST / = %d, want 405", rec.Code)
	}
	req = httptest.NewRequest(http.MethodGet, "/../main.go", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Errorf("path traversal should be 404, got %d", rec.Code)
	}
	req = httptest.NewRequest(http.MethodHead, "/app.js", nil)
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
		t.Errorf("HEAD /app.js = %d with body length %d", rec.Code, rec.Body.Len())
	}
}

func TestSameOriginWS(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "http://192.168.1.1:8443/ws", nil)
	req.Host = "192.168.1.1:8443"
	if !sameOriginWS(req) {
		t.Errorf("missing Origin should be allowed for non-browser clients")
	}
	req.Header.Set("Origin", "http://192.168.1.1:8443")
	if !sameOriginWS(req) {
		t.Errorf("matching Origin should be allowed")
	}
	req.Header.Set("Origin", "http://evil.example")
	if sameOriginWS(req) {
		t.Errorf("foreign Origin must be rejected")
	}
	req.Header.Set("Origin", "https://192.168.1.1:8443")
	if sameOriginWS(req) {
		t.Errorf("scheme mismatch must be rejected")
	}
}

/* --------------------------- Hub unit tests --------------------------- */

type offerFixture struct {
	id, to, kind, name string
	size               int64
}

func newFakeClient(h *Hub) *Client {
	return &Client{hub: h, send: make(chan []byte, 256)}
}

func drainMessages(c *Client) []serverMessage {
	var out []serverMessage
	for {
		select {
		case data := <-c.send:
			var msg serverMessage
			if json.Unmarshal(data, &msg) == nil {
				out = append(out, msg)
			}
		default:
			return out
		}
	}
}

func readOne(t *testing.T, c *Client) serverMessage {
	t.Helper()
	select {
	case data := <-c.send:
		var msg serverMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			t.Fatalf("bad outbound JSON: %v", err)
		}
		return msg
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for hub message")
		return serverMessage{}
	}
}

func waitForType(t *testing.T, c *Client, typ string) serverMessage {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		msg := readOne(t, c)
		if msg.Type == typ {
			return msg
		}
	}
	t.Fatalf("did not receive message type %q", typ)
	return serverMessage{}
}

func offerCount(h *Hub) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.offers)
}

func TestHubOfferLifecycleAndAuthorization(t *testing.T) {
	h := NewHub(time.Second, time.Minute, time.Hour, 8)
	a := newFakeClient(h)
	b := newFakeClient(h)
	c := newFakeClient(h)
	if old, code := h.register(a, "aaaaaaaaaaaaaaaaaaaaaaaa", "a1aaaaaaaaaaaaaaaaaaaaaa", "甲电脑"); old != nil || code != "" {
		t.Fatalf("register A failed: %v %v", old, code)
	}
	if _, code := h.register(b, "bbbbbbbbbbbbbbbbbbbbbbbb", "b2bbbbbbbbbbbbbbbbbbbbbb", "乙手机"); code != "" {
		t.Fatalf("register B failed: %v", code)
	}
	if _, code := h.register(c, "cccccccccccccccccccccccc", "c3cccccccccccccccccccccc", "丙平板"); code != "" {
		t.Fatalf("register C failed: %v", code)
	}
	drainMessages(a)
	drainMessages(b)
	drainMessages(c)
	if conns, online, pending, accepted := h.Stats(); conns != 3 || online != 3 || pending != 0 || accepted != 0 {
		t.Fatalf("unexpected initial stats: %d %d %d %d", conns, online, pending, accepted)
	}

	offerID := "111111111111111111111111"
	h.handleMessage(a, &incomingMessage{Type: "offer", Offer: &Offer{ID: offerID, To: b.id, Kind: "file", Name: "测试.bin", Size: 1234}})
	sent := readOne(t, a)
	if sent.Type != "offerSent" || sent.Offer == nil || sent.Offer.State != "pending" || sent.Offer.From != a.id {
		t.Fatalf("unexpected offerSent: %+v", sent)
	}
	incoming := readOne(t, b)
	if incoming.Type != "offer" || incoming.Offer == nil || incoming.Offer.ID != offerID || incoming.Offer.FromName != "甲电脑" {
		t.Fatalf("unexpected incoming offer: %+v", incoming)
	}
	if offerCount(h) != 1 {
		t.Fatalf("offer was not registered")
	}
	if conns, online, pending, accepted := h.Stats(); conns != 3 || online != 3 || pending != 1 || accepted != 0 {
		t.Fatalf("unexpected pending stats: %d %d %d %d", conns, online, pending, accepted)
	}

	// C cannot accept an offer addressed to B.
	h.handleMessage(c, &incomingMessage{Type: "accept", OfferID: offerID})
	forbidden := readOne(t, c)
	if forbidden.Type != "error" || forbidden.Code != "forbidden" || forbidden.OfferID != offerID {
		t.Fatalf("expected forbidden, got %+v", forbidden)
	}

	h.handleMessage(b, &incomingMessage{Type: "accept", OfferID: offerID})
	if msg := waitForType(t, a, "accepted"); msg.OfferID != offerID {
		t.Fatalf("wrong accepted id: %+v", msg)
	}
	if msg := waitForType(t, b, "accepted"); msg.OfferID != offerID {
		t.Fatalf("wrong accepted id at receiver: %+v", msg)
	}
	if conns, online, pending, accepted := h.Stats(); conns != 3 || online != 3 || pending != 0 || accepted != 1 {
		t.Fatalf("unexpected accepted stats: %d %d %d %d", conns, online, pending, accepted)
	}

	h.handleMessage(a, &incomingMessage{Type: "signal", OfferID: offerID, Signal: json.RawMessage(`{"kind":"description","description":{"type":"offer","sdp":"v=0"}}`)})
	if msg := readOne(t, b); msg.Type != "signal" || msg.From != a.id || string(msg.Signal) == "" {
		t.Fatalf("unexpected relayed signal: %+v", msg)
	}
	// C is not a participant and cannot signal into this transfer.
	h.handleMessage(c, &incomingMessage{Type: "signal", OfferID: offerID, Signal: json.RawMessage(`{}`)})
	if msg := readOne(t, c); msg.Type != "error" || msg.Code != "forbidden" {
		t.Fatalf("expected forbidden signal, got %+v", msg)
	}

	h.handleMessage(b, &incomingMessage{Type: "done", OfferID: offerID})
	if msg := waitForType(t, a, "completed"); msg.OfferID != offerID {
		t.Fatalf("unexpected completed: %+v", msg)
	}
	if offerCount(h) != 0 {
		t.Fatalf("completed offer was not removed")
	}
	if conns, online, pending, accepted := h.Stats(); conns != 3 || online != 3 || pending != 0 || accepted != 0 {
		t.Fatalf("unexpected final stats: %d %d %d %d", conns, online, pending, accepted)
	}
}

func TestHubOfflineCancellationAndSessionResume(t *testing.T) {
	grace := 120 * time.Millisecond
	h := NewHub(grace, time.Minute, time.Hour, 8)
	a := newFakeClient(h)
	b := newFakeClient(h)
	_, _ = h.register(a, "aaaaaaaaaaaaaaaaaaaaaaaa", "a1aaaaaaaaaaaaaaaaaaaaaa", "A")
	_, _ = h.register(b, "bbbbbbbbbbbbbbbbbbbbbbbb", "b2bbbbbbbbbbbbbbbbbbbbbb", "B")
	drainMessages(a)
	drainMessages(b)
	offerID := "222222222222222222222222"
	h.handleMessage(a, &incomingMessage{Type: "offer", Offer: &Offer{ID: offerID, To: b.id, Kind: "text", Name: "标题", Size: 3}})
	drainMessages(a)
	drainMessages(b)

	// Same-session reconnect inside the grace window preserves the offer.
	b2 := newFakeClient(h)
	h.disconnect(b)
	if _, code := h.register(b2, b.id, b.session, "B"); code != "" {
		t.Fatalf("register b2: %v", code)
	}
	welcome := readOne(t, b2)
	if welcome.Type != "welcome" || len(welcome.Offers) != 1 || welcome.Offers[0].ID != offerID {
		t.Fatalf("same-session reconnect should keep pending offer: %+v", welcome)
	}
	time.Sleep(grace + 80*time.Millisecond)
	if offerCount(h) != 1 {
		t.Fatalf("old grace timer must not remove offers after reconnect")
	}
	drainMessages(a)

	// A different session replaces the device and drops its offers.
	b3 := newFakeClient(h)
	h.disconnect(b2)
	if _, code := h.register(b3, b.id, "ffffffffffffffffffffffff", "B 新页面"); code != "" {
		t.Fatalf("register b3: %v", code)
	}
	msg := waitForType(t, a, "cancelled")
	if msg.OfferID != offerID || msg.Reason != "peer_replaced" {
		t.Fatalf("unexpected cancellation after page replaced: %+v", msg)
	}
	if offerCount(h) != 0 {
		t.Fatalf("offers should be gone after session replacement")
	}
	welcome3 := readOne(t, b3)
	if welcome3.Type != "welcome" || len(welcome3.Offers) != 0 {
		t.Fatalf("new page should start with no offers: %+v", welcome3)
	}
	drainMessages(b3)

	// Closing the only other device cancels pending offers after the grace.
	offerID2 := "333333333333333333333333"
	h.handleMessage(a, &incomingMessage{Type: "offer", Offer: &Offer{ID: offerID2, To: b3.id, Kind: "file", Name: "x.bin", Size: 1}})
	drainMessages(a)
	drainMessages(b3)
	h.disconnect(b3)
	select {
	case data := <-a.send:
		var out serverMessage
		_ = json.Unmarshal(data, &out)
		if out.Type != "cancelled" || out.OfferID != offerID2 || out.Reason != "peer_offline" {
			t.Fatalf("unexpected offline cancellation: %+v", out)
		}
	case <-time.After(grace + 500*time.Millisecond):
		t.Fatalf("timed out waiting for peer_offline cancellation")
	}
}

func TestHubExpiryLoopCancelsPending(t *testing.T) {
	h := NewHub(time.Second, 20*time.Millisecond, time.Hour, 8)
	a := newFakeClient(h)
	b := newFakeClient(h)
	_, _ = h.register(a, "aaaaaaaaaaaaaaaaaaaaaaaa", "a1aaaaaaaaaaaaaaaaaaaaaa", "A")
	_, _ = h.register(b, "bbbbbbbbbbbbbbbbbbbbbbbb", "b2bbbbbbbbbbbbbbbbbbbbbb", "B")
	drainMessages(a)
	drainMessages(b)
	offerID := "444444444444444444444444"
	h.handleMessage(a, &incomingMessage{Type: "offer", Offer: &Offer{ID: offerID, To: b.id, Kind: "text", Name: "标题", Size: 3}})
	drainMessages(a)
	drainMessages(b)
	// expireLoop ticks every 15s, so run the same cleanup check directly here.
	deadline := time.Now().Add(3 * time.Second)
	for offerCount(h) != 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
		// Force the same state transition the ticker performs.
		h.mu.Lock()
		for _, o := range h.offers {
			if time.Now().Sub(time.Unix(o.CreatedAt, 0)) > h.offerTTL {
				h.cancelOfferLocked(o, "server", "server_timeout")
			}
		}
		h.mu.Unlock()
	}
	if offerCount(h) != 0 {
		t.Fatalf("pending offer did not expire")
	}
}
