package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// The router may boot without a correct clock, so validity is deliberately
// anchored to a wide fixed window instead of time.Now(). Clients on the LAN
// have a correct clock; the certificate is valid from 2020 to 2040.
var (
	certNotBefore = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	certNotAfter  = time.Date(2040, 1, 1, 0, 0, 0, 0, time.UTC)
)

const (
	caCertFile   = "ca.pem"
	caKeyFile    = "ca-key.pem"
	leafCertFile = "cert.pem"
	leafKeyFile  = "key.pem"
)

func randomSerial() (*big.Int, error) {
	limit := new(big.Int).Lsh(big.NewInt(1), 128)
	for i := 0; i < 4; i++ {
		n, err := rand.Int(rand.Reader, limit)
		if err != nil {
			return nil, err
		}
		if n.Sign() > 0 {
			return n, nil
		}
	}
	return nil, errors.New("could not generate a serial number")
}

func writePEM(path, typ string, der []byte, mode os.FileMode) error {
	data := pem.EncodeToMemory(&pem.Block{Type: typ, Bytes: der})
	if data == nil {
		return errors.New("could not encode PEM")
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, mode); err != nil {
		return err
	}
	if err := os.Chmod(tmp, mode); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

func localNames() (dnsNames []string, ips []net.IP) {
	dnsSet := map[string]struct{}{"localhost": {}}
	if host, err := os.Hostname(); err == nil {
		host = strings.TrimSuffix(strings.TrimSpace(host), ".")
		if host != "" && isValidDNSName(host) {
			dnsSet[host] = struct{}{}
			if !strings.Contains(host, ".") {
				dnsSet[host+".local"] = struct{}{}
			}
		}
	}
	for name := range dnsSet {
		dnsNames = append(dnsNames, name)
	}
	sort.Strings(dnsNames)

	ipSet := map[string]net.IP{"127.0.0.1": net.ParseIP("127.0.0.1")}
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 {
				continue
			}
			addrs, err := iface.Addrs()
			if err != nil {
				continue
			}
			for _, addr := range addrs {
				var ip net.IP
				switch v := addr.(type) {
				case *net.IPNet:
					ip = v.IP
				case *net.IPAddr:
					ip = v.IP
				}
				if ip == nil || ip.IsUnspecified() {
					continue
				}
				if ip.To4() != nil {
					ip = ip.To4()
				}
				ipSet[ip.String()] = ip
			}
		}
	}
	keys := make([]string, 0, len(ipSet))
	for k := range ipSet {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		ips = append(ips, ipSet[k])
	}
	return dnsNames, ips
}

func isValidDNSName(name string) bool {
	if len(name) == 0 || len(name) > 253 {
		return false
	}
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '.' || r == '_' {
			continue
		}
		return false
	}
	return true
}

func loadCAPair(dir string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	certPEM, err := os.ReadFile(filepath.Join(dir, caCertFile))
	if err != nil {
		return nil, nil, err
	}
	keyPEM, err := os.ReadFile(filepath.Join(dir, caKeyFile))
	if err != nil {
		return nil, nil, err
	}
	cb, _ := pem.Decode(certPEM)
	kb, _ := pem.Decode(keyPEM)
	if cb == nil || cb.Type != "CERTIFICATE" || kb == nil {
		return nil, nil, errors.New("invalid CA files")
	}
	cert, err := x509.ParseCertificate(cb.Bytes)
	if err != nil {
		return nil, nil, err
	}
	priv, err := x509.ParseECPrivateKey(kb.Bytes)
	if err != nil {
		return nil, nil, err
	}
	if !cert.IsCA || !cert.NotAfter.After(time.Now().Add(90*24*time.Hour)) {
		return nil, nil, errors.New("CA is invalid or about to expire")
	}
	if !priv.PublicKey.Equal(cert.PublicKey) {
		return nil, nil, errors.New("CA key does not match certificate")
	}
	return cert, priv, nil
}

func makeCA(dir string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	serial, err := randomSerial()
	if err != nil {
		return nil, nil, err
	}
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "LanShare Local CA", Organization: []string{"LanShare"}},
		NotBefore:             certNotBefore,
		NotAfter:              certNotAfter,
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign | x509.KeyUsageDigitalSignature,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLenZero:        true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, err
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, err
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, nil, err
	}
	if err := writePEM(filepath.Join(dir, caCertFile), "CERTIFICATE", der, 0o644); err != nil {
		return nil, nil, err
	}
	if err := writePEM(filepath.Join(dir, caKeyFile), "EC PRIVATE KEY", keyDER, 0o600); err != nil {
		return nil, nil, err
	}
	return cert, key, nil
}

func loadLeaf(dir string) (*x509.Certificate, error) {
	certPEM, err := os.ReadFile(filepath.Join(dir, leafCertFile))
	if err != nil {
		return nil, err
	}
	keyPEM, err := os.ReadFile(filepath.Join(dir, leafKeyFile))
	if err != nil {
		return nil, err
	}
	if _, err := tls.X509KeyPair(certPEM, keyPEM); err != nil {
		return nil, err
	}
	cb, _ := pem.Decode(certPEM)
	if cb == nil {
		return nil, errors.New("invalid leaf certificate")
	}
	return x509.ParseCertificate(cb.Bytes)
}

func certContainsAll(cert *x509.Certificate, dnsNames []string, ips []net.IP) bool {
	haveIP := make(map[string]struct{}, len(cert.IPAddresses))
	for _, ip := range cert.IPAddresses {
		haveIP[ip.String()] = struct{}{}
	}
	for _, ip := range ips {
		if _, ok := haveIP[ip.String()]; !ok {
			return false
		}
	}
	haveDNS := make(map[string]struct{}, len(cert.DNSNames))
	for _, name := range cert.DNSNames {
		haveDNS[strings.ToLower(name)] = struct{}{}
	}
	for _, name := range dnsNames {
		if _, ok := haveDNS[strings.ToLower(name)]; !ok {
			return false
		}
	}
	return true
}

func makeLeaf(dir string, caCert *x509.Certificate, caKey *ecdsa.PrivateKey, dnsNames []string, ips []net.IP) error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	serial, err := randomSerial()
	if err != nil {
		return err
	}
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "LanShare", Organization: []string{"LanShare"}},
		NotBefore:             certNotBefore,
		NotAfter:              certNotAfter,
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              dnsNames,
		IPAddresses:           ips,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, caCert, &key.PublicKey, caKey)
	if err != nil {
		return err
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return err
	}
	if err := writePEM(filepath.Join(dir, leafKeyFile), "EC PRIVATE KEY", keyDER, 0o600); err != nil {
		return err
	}
	return writePEM(filepath.Join(dir, leafCertFile), "CERTIFICATE", der, 0o644)
}

// ensureCertificates prepares a local CA and a server certificate covering all
// current interface addresses. It returns the leaf certificate/key paths.
func ensureCertificates(dir string) (string, string, error) {
	if dir == "" {
		return "", "", errors.New("empty certificate directory")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	dnsNames, ips := localNames()
	caCert, caKey, caErr := loadCAPair(dir)
	leaf, leafErr := loadLeaf(dir)
	now := time.Now()
	leafOK := leafErr == nil &&
		leaf.NotBefore.Before(now) &&
		leaf.NotAfter.After(now.Add(90*24*time.Hour)) &&
		certContainsAll(leaf, dnsNames, ips)
	if leafOK && caErr == nil {
		if err := leaf.CheckSignatureFrom(caCert); err != nil {
			leafOK = false
		}
	}
	if caErr != nil {
		var err error
		caCert, caKey, err = makeCA(dir)
		if err != nil {
			return "", "", fmt.Errorf("create local CA: %w", err)
		}
		leafOK = false
	}
	if !leafOK {
		if err := makeLeaf(dir, caCert, caKey, dnsNames, ips); err != nil {
			return "", "", fmt.Errorf("create server certificate: %w", err)
		}
	}
	certPath := filepath.Join(dir, leafCertFile)
	keyPath := filepath.Join(dir, leafKeyFile)
	if _, err := tls.LoadX509KeyPair(certPath, keyPath); err != nil {
		return "", "", fmt.Errorf("load generated certificate: %w", err)
	}
	return certPath, keyPath, nil
}
