package main

import (
	"context"
	"crypto/tls"
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"
)

//go:embed web
var embeddedWeb embed.FS

const version = "2.2.0"

const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws: wss:; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'self'"

type staticAsset struct {
	body        []byte
	contentType string
}

func loadAssets() (map[string]staticAsset, error) {
	sub, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		return nil, err
	}
	names := map[string]string{
		"index.html":  "text/html; charset=utf-8",
		"app.js":      "text/javascript; charset=utf-8",
		"style.css":   "text/css; charset=utf-8",
		"favicon.svg": "image/svg+xml",
	}
	assets := make(map[string]staticAsset, len(names))
	for name, ct := range names {
		body, err := fs.ReadFile(sub, name)
		if err != nil {
			return nil, fmt.Errorf("embedded asset %s: %w", name, err)
		}
		assets["/"+name] = staticAsset{body: body, contentType: ct}
	}
	return assets, nil
}

func staticHandler(assets map[string]staticAsset) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "/" {
			p = "/index.html"
		}
		asset, ok := assets[p]
		if !ok {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h := w.Header()
		h.Set("Content-Type", asset.contentType)
		h.Set("Cache-Control", "no-cache, no-store, must-revalidate")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if p == "/index.html" {
			h.Set("Content-Security-Policy", contentSecurityPolicy)
		}
		if r.Method == http.MethodHead {
			w.WriteHeader(http.StatusOK)
			return
		}
		_, _ = w.Write(asset.body)
	}
}

func main() {
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(24 << 20)

	listen := flag.String("listen", "0.0.0.0:8443", "listen address, e.g. 0.0.0.0:8443")
	certDir := flag.String("cert-dir", "/etc/lanshare/tls", "directory for the auto-generated local CA and server certificate")
	certFile := flag.String("cert", "", "optional custom server certificate (PEM); requires -key")
	keyFile := flag.String("key", "", "optional custom server private key (PEM); requires -cert")
	useTLS := flag.Bool("tls", true, "serve HTTPS (required by most browsers for WebRTC); set -tls=false only for local development")
	grace := flag.Duration("grace", defaultGrace, "how long a reconnecting device keeps its offers")
	offerTTL := flag.Duration("offer-ttl", defaultOfferTTL, "how long an unanswered request stays pending")
	acceptedTTL := flag.Duration("accepted-ttl", defaultAcceptedTTL, "safety expiry for an accepted transfer record")
	maxConns := flag.Int("max-conns", defaultMaxConns, "maximum simultaneous WebSocket clients")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println("lanshare", version)
		return
	}

	assets, err := loadAssets()
	if err != nil {
		log.Fatalf("load web assets: %v", err)
	}
	hub := NewHub(*grace, *offerTTL, *acceptedTTL, *maxConns)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", hub.ServeWS)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		connections, online, pending, accepted := hub.Stats()
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = fmt.Fprintf(w, `{"ok":true,"service":"lanshare","version":"%s","connections":%d,"online":%d,"pending":%d,"accepted":%d}`, version, connections, online, pending, accepted)
	})
	mux.Handle("/", staticHandler(assets))

	server := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		TLSNextProto:      make(map[string]func(*http.Server, *tls.Conn, http.Handler)),
		ErrorLog:          log.New(os.Stderr, "http: ", log.LstdFlags),
	}

	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		log.Fatalf("listen %s: %v", *listen, err)
	}
	scheme := "http"
	if *useTLS {
		scheme = "https"
		var certPath, keyPath string
		customCert := *certFile != "" || *keyFile != ""
		if customCert {
			if *certFile == "" || *keyFile == "" {
				log.Fatalf("both -cert and -key are required when using a custom certificate")
			}
			certPath, keyPath = *certFile, *keyFile
		} else {
			certPath, keyPath, err = ensureCertificates(*certDir)
			if err != nil {
				log.Fatalf("prepare TLS certificate: %v", err)
			}
			log.Printf("TLS certificate: %s (trust %s on client devices to avoid the browser warning)", certPath, *certDir+"/"+caCertFile)
		}
		cert, err := tls.LoadX509KeyPair(certPath, keyPath)
		if err != nil {
			log.Fatalf("load TLS certificate: %v", err)
		}
		tlsConfig := &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
			NextProtos:   []string{"http/1.1"},
		}
		ln = tls.NewListener(ln, tlsConfig)
	} else {
		log.Printf("WARNING: TLS disabled; many browsers block WebRTC on plain HTTP LAN origins. Use -tls=true for real devices.")
	}

	go hub.expireLoop(ctx)

	log.Printf("LanShare P2P %s listening on %s://%s", version, scheme, *listen)
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
	}()
	if err := server.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server: %v", err)
	}
}
