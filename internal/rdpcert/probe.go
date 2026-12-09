// Package rdpcert inspects RDP TLS certificates without transmitting credentials.
package rdpcert

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"strconv"
	"time"

	"remote-desktop/internal/guac"
)

type Info struct {
	Fingerprint  string    `json:"fingerprint"`
	Subject      string    `json:"subject"`
	Issuer       string    `json:"issuer"`
	NotBefore    time.Time `json:"notBefore"`
	NotAfter     time.Time `json:"notAfter"`
	Verified     bool      `json:"verified"`
	Verification string    `json:"verification"`
	CanTrust     bool      `json:"canTrust"`
}

// Probe uses the private guacd socket. No account or password is included.
func Probe(ctx context.Context, engine, host string, port int, tls10Compat bool, roots *x509.CertPool) (Info, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := guac.DialContext(ctx, engine)
	if err != nil {
		return Info{}, fmt.Errorf("无法连接远程桌面引擎")
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	conn.SetDeadline(deadline)
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	params := map[string]string{"hostname": host, "port": strconv.Itoa(port), "security": "any", "cert-fingerprints": "inspect-only", "disable-audio": "true"}
	if tls10Compat {
		params["tls10-compat"] = "true"
	}
	decoder, err := guac.Handshake(conn, "rdp", params, 800, 600, 96, "UTC")
	if err != nil {
		return Info{}, fmt.Errorf("无法启动 RDP 安全检查")
	}
	reply, err := decoder.Read()
	if err != nil || len(reply) != 2 || reply[0] != "rdp-probe" || reply[1] == "failed" {
		return Info{}, fmt.Errorf("FreeRDP 未能完成安全协商，请检查目标地址、端口和远程桌面配置")
	}
	if reply[1] == LegacyRDP {
		return Info{Verification: LegacyRDP}, nil
	}
	return inspectChain([]byte(reply[1]), host, roots)
}

const LegacyRDP = "legacy-rdp"

func inspectChain(chain []byte, host string, roots *x509.CertPool) (Info, error) {
	if len(chain) > 262144 {
		return Info{}, fmt.Errorf("目标证书链过长")
	}
	var leaf *x509.Certificate
	intermediates := x509.NewCertPool()
	for len(bytes.TrimSpace(chain)) > 0 {
		block, rest := pem.Decode(chain)
		if block == nil || block.Type != "CERTIFICATE" {
			return Info{}, fmt.Errorf("目标证书格式无效")
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return Info{}, fmt.Errorf("无法读取目标证书")
		}
		if leaf == nil {
			leaf = cert
		} else {
			intermediates.AddCert(cert)
		}
		chain = rest
	}
	if leaf == nil {
		return Info{}, fmt.Errorf("引擎未返回目标证书")
	}
	hash := sha256.Sum256(leaf.Raw)
	info := Info{Fingerprint: hex.EncodeToString(hash[:]), Subject: bounded(leaf.Subject.String()), Issuer: bounded(leaf.Issuer.String()), NotBefore: leaf.NotBefore, NotAfter: leaf.NotAfter, Verification: "unknown_authority"}
	now := time.Now()
	info.CanTrust = !now.Before(leaf.NotBefore) && now.Before(leaf.NotAfter)
	_, err := leaf.Verify(x509.VerifyOptions{DNSName: host, Roots: roots, Intermediates: intermediates, CurrentTime: now})
	if err == nil {
		info.Verified = true
		info.Verification = "valid"
	} else {
		var hostname x509.HostnameError
		var invalid x509.CertificateInvalidError
		if errors.As(err, &hostname) {
			info.Verification = "name_mismatch"
		}
		if errors.As(err, &invalid) && invalid.Reason == x509.Expired {
			info.Verification = "expired"
		}
	}
	if !info.CanTrust {
		info.Verification = "expired"
	}
	return info, nil
}
func bounded(s string) string {
	r := []rune(s)
	if len(r) > 1024 {
		return string(r[:1024])
	}
	return s
}
