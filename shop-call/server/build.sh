#!/bin/sh
# Builds dist/ShopCall.exe. Needs Go and gcc-mingw-w64-x86-64.
set -e
cd "$(dirname "$0")"
if [ ! -d build/ntfy ]; then
  mkdir -p build
  dir=$(cd / && go mod download -json heckel.io/ntfy/v2@v2.39.0 | sed -n 's/.*"Dir": "\(.*\)".*/\1/p')
  cp -r "$dir" build/ntfy.tmp
  chmod -R u+w build/ntfy.tmp
  mkdir -p build/ntfy.tmp/server/site build/ntfy.tmp/server/docs
  touch build/ntfy.tmp/server/site/index.html build/ntfy.tmp/server/site/app.html build/ntfy.tmp/server/docs/index.html
  mv build/ntfy.tmp build/ntfy
fi
[ -f go.sum ] || go mod tidy
TAGS=nofirebase,nopayments,nowebpush,sqlite_omit_load_extension
CGO_ENABLED=1 GOOS=windows GOARCH=amd64 CC=x86_64-w64-mingw32-gcc \
  go build -trimpath -tags $TAGS -ldflags '-s -w -extldflags "-static"' -o dist/ShopCall.exe .
