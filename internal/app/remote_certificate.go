package app

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"database/sql"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"os"
	"time"
)

// Keep the self-signed identity across restarts and include it in workspace backups.
func (a *App) remoteCertificate() (tls.Certificate, string, error) {
	const key = "remote-listener-certificate"
	var sealed []byte
	var cert tls.Certificate
	err := a.db.QueryRow("SELECT value FROM app_settings WHERE key=?", key).Scan(&sealed)
	if err == nil {
		data, err := a.vault.Decrypt(sealed, key)
		if err != nil {
			return cert, "", err
		}
		cert, err = tls.X509KeyPair(data, data)
		if err != nil {
			return cert, "", err
		}
		leaf, err := x509.ParseCertificate(cert.Certificate[0])
		if err != nil {
			return cert, "", err
		}
		if time.Until(leaf.NotAfter) > 24*time.Hour {
			return cert, certificateFingerprint(cert), nil
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return cert, "", err
	}
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return cert, "", err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return cert, "", err
	}
	now := time.Now()
	leaf := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "Remote Desktop"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.AddDate(1, 0, 0),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"localhost"},
	}
	if host, err := os.Hostname(); err == nil {
		leaf.DNSNames = append(leaf.DNSNames, host)
	}
	addresses, _ := net.InterfaceAddrs()
	for _, addr := range addresses {
		if ip, _, err := net.ParseCIDR(addr.String()); err == nil {
			leaf.IPAddresses = append(leaf.IPAddresses, ip)
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, leaf, leaf, &private.PublicKey, private)
	if err != nil {
		return cert, "", err
	}
	secret, err := x509.MarshalECPrivateKey(private)
	if err != nil {
		return cert, "", err
	}
	data := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: secret})...)
	cert, err = tls.X509KeyPair(data, data)
	if err != nil {
		return cert, "", err
	}
	sealed, err = a.vault.Encrypt(data, key)
	if err != nil {
		return cert, "", err
	}
	_, err = a.db.Exec("INSERT INTO app_settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, sealed)
	return cert, certificateFingerprint(cert), err
}
func certificateFingerprint(cert tls.Certificate) string {
	digest := sha256.Sum256(cert.Certificate[0])
	return hex.EncodeToString(digest[:])
}
