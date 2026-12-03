XPI := dist/tab-domain-recorder.xpi
EXTENSION_FILES := manifest.json background.js network.js popup.html popup.js popup.css \
                   icons/icon.svg vendor/tldts.umd.min.js vendor/TLDTS-LICENSE LICENSE

.PHONY: build
build:
	mkdir -p dist
	@set -eu; \
	  archive=$$(mktemp "$(XPI).XXXXXX"); \
	  trap 'rm -f "$$archive"' EXIT; \
	  zip -q -X - $(EXTENSION_FILES) > "$$archive"; \
	  mv -f "$$archive" "$(XPI)"
