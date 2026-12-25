// Shop Call: serves the phone page and carries its messages over the shop's
// own Wi-Fi, using an embedded ntfy server.
package main

import (
	"bufio"
	"crypto/rand"
	"crypto/tls"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"html/template"
	stdlog "log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/skip2/go-qrcode"
	"heckel.io/ntfy/v2/log"
	"heckel.io/ntfy/v2/server"
)

const (
	httpPort  = "8080"
	httpsPort = "8443"
	ntfyAddr  = "127.0.0.1:18080"
	setupURL  = "http://localhost:" + httpPort + "/setup"
)

//go:embed index.html
var page []byte

//go:embed setup.html
var setupHTML string

var setupTemplate = template.Must(template.New("setup").Parse(setupHTML))

func main() {
	quiet := flag.Bool("quiet", false, "do not open the setup page")
	ipFlag := flag.String("ip", "", "address of this computer on the shop Wi-Fi (default: detect)")
	dataFlag := flag.String("data", "", "data folder")
	flag.Parse()
	if err := run(*quiet, *ipFlag, *dataFlag); err != nil {
		fmt.Println("\nERROR:", err)
		fmt.Println("Press Enter to close.")
		bufio.NewReader(os.Stdin).ReadString('\n')
		os.Exit(1)
	}
}

func run(quiet bool, ip, data string) error {
	if data == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		data = filepath.Join(base, "ShopCall")
	}
	if err := os.MkdirAll(data, 0o700); err != nil {
		return err
	}
	if ip == "" {
		ip = lanIP()
	}
	if ip == "" {
		return errors.New("this computer is not connected to the shop network")
	}
	if a, err := netip.ParseAddr(ip); err != nil || !a.Is4() || !a.IsPrivate() {
		return fmt.Errorf("%q is not a local network address", ip)
	}
	// Bind first, so a second copy stops before touching the first one's data.
	plain, err := net.Listen("tcp", ":"+httpPort)
	if err != nil {
		return fmt.Errorf("port %s is in use; is Shop Call already running? (%w)", httpPort, err)
	}
	secure, err := net.Listen("tcp", ":"+httpsPort)
	if err != nil {
		return fmt.Errorf("port %s is in use (%w)", httpsPort, err)
	}
	code, err := loadCode(filepath.Join(data, "code.txt"))
	if err != nil {
		return err
	}
	ca, leaf, err := certificates(data, net.ParseIP(ip))
	if err != nil {
		return err
	}
	logFile, err := os.OpenFile(filepath.Join(data, "shop-call.log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	log.SetOutput(logFile)
	log.SetLevel(log.WarnLevel)

	fail := make(chan error, 3)
	if err := startNtfy(data, ip, fail); err != nil {
		return err
	}
	store, err := openStore(data)
	if err != nil {
		return err
	}
	h := handler(&API{store: store, code: code, ip: ip}, ca)
	errLog := stdlog.New(logFile, "", stdlog.LstdFlags)
	go func() {
		fail <- (&http.Server{Handler: h, ErrorLog: errLog, ReadHeaderTimeout: 10 * time.Second}).Serve(plain)
	}()
	go func() {
		s := &http.Server{Handler: h, ErrorLog: errLog, ReadHeaderTimeout: 10 * time.Second,
			TLSConfig: &tls.Config{Certificates: []tls.Certificate{leaf}, MinVersion: tls.VersionTLS12}}
		fail <- s.ServeTLS(secure, "", "")
	}()
	keepAwake()
	fmt.Printf("Shop Call is running. Keep this window open (you can minimize it).\n\nSetup page: %s\nThis computer: %s\n", setupURL, ip)
	if !quiet {
		openBrowser(setupURL)
	}
	return <-fail
}

func startNtfy(data, ip string, fail chan error) error {
	c := server.NewConfig()
	c.BaseURL = "http://" + ip + ":" + httpPort
	c.ListenHTTP = []string{ntfyAddr}
	c.CacheFile = filepath.Join(data, "messages.db")
	c.VisitorMessageDailyLimit = 0
	c.BehindProxy = true // so that every phone counts as its own visitor
	for _, p := range []string{"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8"} {
		c.VisitorRequestExemptPrefixes = append(c.VisitorRequestExemptPrefixes, netip.MustParsePrefix(p))
	}
	s, err := server.New(c)
	if err != nil {
		return err
	}
	go func() { fail <- s.Run() }()
	for range 100 {
		if conn, err := net.DialTimeout("tcp", ntfyAddr, time.Second); err == nil {
			conn.Close()
			return nil
		}
		select {
		case err := <-fail:
			return err
		case <-time.After(50 * time.Millisecond):
		}
	}
	return errors.New("the message server did not start")
}

func handler(api *API, ca []byte) http.Handler {
	ip, code := api.ip, api.code
	proxy := &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(&url.URL{Scheme: "http", Host: ntfyAddr})
			r.SetXForwarded()
		},
	}
	mux := http.NewServeMux()
	mux.Handle("/", proxy)
	api.register(mux)
	mux.Handle("GET /{$}", http.RedirectHandler("/app/", http.StatusFound))
	mux.HandleFunc("GET /app/{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(page)
	})
	mux.HandleFunc("GET /shop-call.crt", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-x509-ca-cert")
		w.Header().Set("Content-Disposition", `attachment; filename="shop-call.crt"`)
		w.Write(ca)
	})
	mux.HandleFunc("GET /setup", localOnly(func(w http.ResponseWriter, r *http.Request) {
		plain := api.plainURL()
		api.store.mu.Lock()
		people := api.store.publicPeople()
		api.store.mu.Unlock()
		on, can := autostart()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		setupTemplate.Execute(w, map[string]any{
			"IP": ip, "Autostart": on, "CanAutostart": can,
			"Down": qr(plain + "/app/#" + code), "Up": qr(plain + "/app/#" + code + "-up"), "People": people,
		})
	}))
	change := func(do func(*http.Request) error) http.HandlerFunc {
		return localOnly(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Origin") != "http://"+r.Host {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			if err := do(r); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			http.Redirect(w, r, "/setup", http.StatusSeeOther)
		})
	}
	mux.HandleFunc("POST /setup/autostart", change(func(r *http.Request) error { return setAutostart(r.FormValue("on") == "1") }))
	mux.HandleFunc("POST /setup/remove", change(func(r *http.Request) error { return api.remove(r.FormValue("id")) }))
	return mux
}

// localOnly keeps the setup page, which shows the secret code, on this computer.
// The Host check stops other websites from reaching it through DNS tricks.
func localOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil || !a.Addr().Unmap().IsLoopback() || (r.Host != "localhost:"+httpPort && r.Host != "127.0.0.1:"+httpPort) {
			http.Error(w, "Open this page on the shop computer.", http.StatusForbidden)
			return
		}
		next(w, r)
	}
}

func qr(text string) template.URL {
	png, err := qrcode.Encode(text, qrcode.Medium, 440)
	if err != nil {
		return ""
	}
	return template.URL("data:image/png;base64," + base64.StdEncoding.EncodeToString(png))
}

func loadCode(file string) (string, error) {
	b, err := os.ReadFile(file)
	if err == nil {
		if code := strings.TrimSpace(string(b)); regexp.MustCompile(`^shop-[a-z0-9]{20,}$`).MatchString(code) {
			return code, nil
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	raw := make([]byte, 12)
	rand.Read(raw)
	code := "shop-" + hex.EncodeToString(raw)
	return code, os.WriteFile(file, []byte(code), 0o600)
}

var virtualAdapter = regexp.MustCompile(`(?i)vethernet|virtual|vmware|vbox|wsl|docker|tailscale|zerotier|wireguard|openvpn|vpn|tap|tun|bluetooth|loopback`)

// lanIP picks the address phones on the same Wi-Fi can reach, skipping VPNs and virtual machines.
func lanIP() string {
	var route string
	if c, err := net.Dial("udp4", "192.0.2.1:9"); err == nil { // sends nothing
		route = c.LocalAddr().(*net.UDPAddr).IP.String()
		c.Close()
	}
	best, bestScore := "", 0
	ifaces, _ := net.Interfaces()
	for _, i := range ifaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || !n.IP.IsPrivate() {
				continue
			}
			score := 1
			if !virtualAdapter.MatchString(i.Name) {
				score += 4
			}
			if n.IP.String() == route {
				score += 2
			}
			if n.IP.To4()[0] == 192 {
				score++
			}
			if score > bestScore {
				best, bestScore = n.IP.String(), score
			}
		}
	}
	return best
}
