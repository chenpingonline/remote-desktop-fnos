package rdpcert

import (
	"encoding/pem"

	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"

	"math/big"
	"net"
	"strconv"

	"testing"
	"time"
)

func certificate(t *testing.T, expired bool) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	key, e := rsa.GenerateKey(rand.Reader, 2048)
	if e != nil {
		t.Fatal(e)
	}
	end := time.Now().Add(time.Hour)
	if expired {
		end = time.Now().Add(-time.Minute)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "RDP test"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: end, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IsCA: true, BasicConstraintsValid: true}
	der, e := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if e != nil {
		t.Fatal(e)
	}
	parsed, e := x509.ParseCertificate(der)
	if e != nil {
		t.Fatal(e)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, parsed
}
func TestInspectEngineCertificateChain(t *testing.T) {
	for _, expired := range []bool{false, true} {
		cert, root := certificate(t, expired)
		chain := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]})
		for _, trusted := range []bool{false, true} {
			t.Run("expired="+strconv.FormatBool(expired)+"/trusted="+strconv.FormatBool(trusted), func(t *testing.T) {
				roots := x509.NewCertPool()
				if trusted {
					roots.AddCert(root)
				}
				info, err := inspectChain(chain, "127.0.0.1", roots)
				if err != nil || info.CanTrust == expired || info.Verified != (trusted && !expired) || len(info.Fingerprint) != 64 {
					t.Fatal(info, err)
				}
			})
		}
	}
}
func TestInvalidEngineCertificateNeverOffersLegacy(t *testing.T) {
	for _, chain := range [][]byte{nil, []byte("legacy-rdp"), []byte("invalid certificate"), make([]byte, 262145)} {
		if _, err := inspectChain(chain, "localhost", nil); err == nil {
			t.Fatal("accepted invalid certificate")
		}
	}
}
