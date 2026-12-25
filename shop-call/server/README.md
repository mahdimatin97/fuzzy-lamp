# Shop Call

One Windows program that lets everyone in a two-floor shop reach each other over the shop's own Wi-Fi:
one-tap calls, urgent calls that ring until answered, text, photos, hospitality orders, push-to-talk voice
and a seven-day history, to one person, one floor or everyone. Run `ShopCall.exe`; it opens a setup page with QR codes.

It embeds [ntfy](https://github.com/binwiederhier/ntfy) (Apache-2.0 / GPLv2) to notify Android phones whose page is closed.
Phones use port 8080 (HTTP) or 8443 (HTTPS, needed for the microphone). Data lives in `%AppData%\ShopCall`.

Build: `./build.sh` (needs Go and `gcc-mingw-w64-x86-64`) writes `dist/ShopCall.exe`.

Test: `go test -tags nofirebase,nopayments,nowebpush .` (after the first build).
