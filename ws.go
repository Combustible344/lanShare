package main

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// A deliberately small RFC 6455 server implementation. LanShare only needs
// text frames, ping/pong and close, so pulling in a WebSocket dependency would
// cost more flash space and review surface than it is worth.

const (
	wsContinuation = 0x0
	wsText         = 0x1
	wsBinary       = 0x2
	wsClose        = 0x8
	wsPing         = 0x9
	wsPong         = 0xA

	wsGUID          = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	maxWSMessage    = 128 << 10
	wsWriteTimeout  = 10 * time.Second
	wsHandshakeTime = 10 * time.Second
)

var (
	errWSClosed   = errors.New("websocket closed")
	errWSProtocol = errors.New("websocket protocol error")
	errWSTooLarge = errors.New("websocket message too large")
)

type wsConn struct {
	conn        net.Conn
	br          *bufio.Reader
	bw          *bufio.Writer
	writeMu     sync.Mutex
	closeOnce   sync.Once
	idleTimeout time.Duration
}

func headerHasToken(h http.Header, name, token string) bool {
	for _, value := range h.Values(name) {
		for _, part := range strings.Split(value, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}
	return false
}

// sameOriginWS rejects cross-site browser WebSocket connections. Requests
// without an Origin header (curl, test tools) are left to the handler.
func sameOriginWS(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if !strings.EqualFold(u.Host, r.Host) {
		return false
	}
	if r.TLS != nil {
		return u.Scheme == "https"
	}
	return u.Scheme == "http"
}

func upgradeWS(w http.ResponseWriter, r *http.Request) (*wsConn, error) {
	if r.Method != http.MethodGet {
		return nil, fmt.Errorf("method not allowed")
	}
	if !headerHasToken(r.Header, "Connection", "upgrade") ||
		!headerHasToken(r.Header, "Upgrade", "websocket") {
		return nil, fmt.Errorf("not a websocket upgrade")
	}
	if r.Header.Get("Sec-WebSocket-Version") != "13" {
		w.Header().Set("Sec-WebSocket-Version", "13")
		return nil, fmt.Errorf("unsupported websocket version")
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	if key == "" {
		return nil, fmt.Errorf("missing websocket key")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		return nil, fmt.Errorf("connection cannot be hijacked")
	}
	conn, rw, err := hj.Hijack()
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(wsHandshakeTime))
	sum := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := rw.WriteString(resp); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := rw.Flush(); err != nil {
		_ = conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return &wsConn{conn: conn, br: rw.Reader, bw: rw.Writer}, nil
}

func (c *wsConn) setReadDeadline(t time.Time) {
	_ = c.conn.SetReadDeadline(t)
}

func (c *wsConn) writeFrame(opcode byte, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout))
	err := c.writeFrameLocked(opcode, payload)
	_ = c.conn.SetWriteDeadline(time.Time{})
	return err
}

func (c *wsConn) writeFrameLocked(opcode byte, payload []byte) error {
	var hdr [10]byte
	hdr[0] = 0x80 | opcode
	n := len(payload)
	hlen := 2
	switch {
	case n < 126:
		hdr[1] = byte(n)
	case n <= 65535:
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		hlen = 4
	default:
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		hlen = 10
	}
	if _, err := c.bw.Write(hdr[:hlen]); err != nil {
		return err
	}
	if n > 0 {
		if _, err := c.bw.Write(payload); err != nil {
			return err
		}
	}
	return c.bw.Flush()
}

func (c *wsConn) writeJSON(data []byte) error {
	return c.writeFrame(wsText, data)
}

func closePayload(code int, reason string) []byte {
	if len(reason) > 123 {
		reason = reason[:123]
	}
	buf := make([]byte, 2+len(reason))
	binary.BigEndian.PutUint16(buf[:2], uint16(code))
	copy(buf[2:], reason)
	return buf
}

// closeWithCode sends a close frame (best effort) and closes the socket.
func (c *wsConn) closeWithCode(code int, reason string) {
	c.closeOnce.Do(func() {
		c.writeMu.Lock()
		_ = c.conn.SetWriteDeadline(time.Now().Add(time.Second))
		_ = c.writeFrameLocked(wsClose, closePayload(code, reason))
		c.writeMu.Unlock()
		_ = c.conn.Close()
	})
}

func (c *wsConn) closeNow() {
	c.closeOnce.Do(func() {
		_ = c.conn.Close()
	})
}

func validWSDataOpcode(op byte) bool {
	switch op {
	case wsContinuation, wsText, wsBinary:
		return true
	}
	return false
}

func (c *wsConn) readFrame() (fin bool, opcode byte, payload []byte, err error) {
	if c.idleTimeout > 0 {
		_ = c.conn.SetReadDeadline(time.Now().Add(c.idleTimeout))
	}
	var h [2]byte
	if _, err = io.ReadFull(c.br, h[:]); err != nil {
		return false, 0, nil, err
	}
	fin = h[0]&0x80 != 0
	if h[0]&0x70 != 0 {
		return false, 0, nil, errWSProtocol
	}
	opcode = h[0] & 0x0f
	masked := h[1]&0x80 != 0
	if !masked {
		return false, 0, nil, errWSProtocol
	}
	length := uint64(h[1] & 0x7f)
	switch length {
	case 126:
		var ext [2]byte
		if _, err = io.ReadFull(c.br, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err = io.ReadFull(c.br, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
		if length&(1<<63) != 0 {
			return false, 0, nil, errWSProtocol
		}
	}
	if length > maxWSMessage {
		return false, 0, nil, errWSTooLarge
	}
	isControl := opcode >= 0x8
	if isControl {
		if !fin || length > 125 {
			return false, 0, nil, errWSProtocol
		}
	} else if !validWSDataOpcode(opcode) {
		return false, 0, nil, errWSProtocol
	}
	var mask [4]byte
	if _, err = io.ReadFull(c.br, mask[:]); err != nil {
		return false, 0, nil, err
	}
	payload = make([]byte, int(length))
	if _, err = io.ReadFull(c.br, payload); err != nil {
		return false, 0, nil, err
	}
	for i := range payload {
		payload[i] ^= mask[i&3]
	}
	return fin, opcode, payload, nil
}

// readMessage returns one complete text/binary message, transparently handling
// continuation frames, ping/pong and close. Only text frames are accepted as
// data by the hub.
func (c *wsConn) readMessage() (byte, []byte, error) {
	var message []byte
	var messageOpcode byte
	for {
		fin, opcode, payload, err := c.readFrame()
		if err != nil {
			return 0, nil, err
		}
		switch opcode {
		case wsPing:
			_ = c.writeFrame(wsPong, payload)
			continue
		case wsPong:
			continue
		case wsClose:
			_ = c.writeFrame(wsClose, payload)
			c.closeNow()
			return 0, nil, errWSClosed
		case wsText, wsBinary:
			if messageOpcode != 0 {
				return 0, nil, errWSProtocol
			}
			if fin {
				if opcode == wsText && !utf8.Valid(payload) {
					return 0, nil, errWSProtocol
				}
				return opcode, payload, nil
			}
			messageOpcode = opcode
			message = append(message[:0], payload...)
		case wsContinuation:
			if messageOpcode == 0 {
				return 0, nil, errWSProtocol
			}
			if len(message)+len(payload) > maxWSMessage {
				return 0, nil, errWSTooLarge
			}
			message = append(message, payload...)
			if fin {
				if messageOpcode == wsText && !utf8.Valid(message) {
					return 0, nil, errWSProtocol
				}
				return messageOpcode, message, nil
			}
		default:
			return 0, nil, errWSProtocol
		}
	}
}
