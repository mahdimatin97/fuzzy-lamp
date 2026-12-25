# Shop Call

One Windows program that lets the phone downstairs call the person upstairs over the shop's own Wi-Fi:
one-tap calls, text, hospitality orders and push-to-talk voice. Run `ShopCall.exe`; it opens a setup page with QR codes.

It embeds [ntfy](https://github.com/binwiederhier/ntfy) (Apache-2.0 / GPLv2) as the message server.
Phones use port 8080 (HTTP) or 8443 (HTTPS, needed for the microphone). Data lives in `%AppData%\ShopCall`.

Build: `./build.sh` (needs Go and `gcc-mingw-w64-x86-64`) writes `dist/ShopCall.exe`.
