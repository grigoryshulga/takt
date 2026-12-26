.PHONY: build check test

build:
	mkdir -p bin
	CGO_ENABLED=0 go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o bin/sap-ade-sidecar ./cmd/sap-ade-sidecar

check:
	@test -z "$$(gofmt -l cmd internal)" || { gofmt -l cmd internal; exit 1; }
	go vet -mod=readonly ./...

test:
	go test -mod=readonly -buildvcs=false ./...
