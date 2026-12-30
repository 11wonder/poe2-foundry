# PoE2 Foundry — cross-platform developer Makefile (Windows cmd.exe + Unix sh)
# Default target prints help.

.DEFAULT_GOAL := help

PACK_VERSION ?= 1.0.1
PACK_DIR ?= dist/packs/$(PACK_VERSION)
SERVER_HOST ?= 127.0.0.1
SERVER_PORT ?= 8765
WEB_PORT ?= 5173
INSTALL_DIR ?= D:\Program Files\PoE2 Foundry
PYTHON ?= python
PNPM ?= pnpm

.PHONY: help install datapack datapack-verify \
	dev-server dev-web dev dev-desktop \
	build-web build-server build-cli build-desktop-bin install-desktop build-desktop package-portable build \
	typecheck test-web test-rust test-desktop test \
	clean clean-all

ifeq ($(OS),Windows_NT)
SHELL := cmd.exe
.SHELLFLAGS := /C
export PATH := $(USERPROFILE)\.cargo\bin;$(PATH)

help:
	@echo PoE2 Foundry Makefile targets
	@echo.
	@echo Setup and DataPack:
	@echo   make install           Install workspace JS dependencies
	@echo   make datapack          Compile and verify DataPack into $(PACK_DIR)
	@echo   make datapack-verify   Compile and verify DataPack integrity
	@echo.
	@echo Development:
	@echo   make dev               Start p2f-server + web dev server together
	@echo   make dev-server        Run p2f-server on http://$(SERVER_HOST):$(SERVER_PORT)
	@echo   make dev-web           Run @p2f/web Vite dev server on http://localhost:$(WEB_PORT)
	@echo   make dev-desktop       Launch Tauri desktop dev app [devUrl http://localhost:5173]
	@echo.
	@echo Build and Packaging:
	@echo   make build             Build datapack, web, server, and cli
	@echo   make build-web         Build @p2f/web frontend bundle
	@echo   make build-server      Build release p2f-server binary
	@echo   make build-cli         Build release p2f-cli binary
	@echo   make build-desktop-bin Build @p2f/web and production poe2-foundry.exe [embedded dist]
	@echo   make install-desktop   Build production exe, stop running app, replace in INSTALL_DIR, restart
	@echo   make build-desktop     Build @p2f/web and Tauri NSIS installer
	@echo   make package-portable  Package Windows portable ZIP for pack $(PACK_VERSION)
	@echo.
	@echo Checks and Tests:
	@echo   make test              Run typecheck, test-web, test-rust, and test-desktop
	@echo   make typecheck         Run TypeScript typecheck across workspace
	@echo   make test-web          Run JS/TS tests across workspace
	@echo   make test-rust         Run Rust workspace tests
	@echo   make test-desktop      Run Tauri desktop crate tests
	@echo.
	@echo Cleanup:
	@echo   make clean             Remove apps/web/dist and dist/release [keeps dist/packs, target]
	@echo   make clean-all         Run clean plus remove dist/packs and target [destructive]
	@echo.
	@echo Variables [override via VAR=value]:
	@echo   PACK_VERSION=$(PACK_VERSION)  PACK_DIR=$(PACK_DIR)
	@echo   SERVER_HOST=$(SERVER_HOST)  SERVER_PORT=$(SERVER_PORT)  WEB_PORT=$(WEB_PORT)
	@echo   PYTHON=$(PYTHON)  PNPM=$(PNPM)  INSTALL_DIR=$(INSTALL_DIR)

dev-web:
	set "P2F_API_TARGET=http://$(SERVER_HOST):$(SERVER_PORT)" && set "P2F_WEB_PORT=$(WEB_PORT)" && $(PNPM) --filter @p2f/web dev

dev:
	powershell -NoProfile -ExecutionPolicy Bypass -File tools/dev-stack.ps1 -PackDir "$(PACK_DIR)" -ServerHost "$(SERVER_HOST)" -ServerPort $(SERVER_PORT) -WebPort $(WEB_PORT) -Pnpm "$(PNPM)"

dev-desktop:
	cd apps\desktop\src-tauri && cargo tauri dev

install-desktop: build-desktop-bin
	powershell -NoProfile -ExecutionPolicy Bypass -File tools/install-desktop.ps1 -InstallDir "$(INSTALL_DIR)" -PackDir "$(PACK_DIR)"

build-desktop: build-web
	cd apps\desktop\src-tauri && cargo tauri build --bundles nsis

package-portable:
	powershell -NoProfile -ExecutionPolicy Bypass -File apps/desktop/scripts/package-portable-windows.ps1 -PackVersion "$(PACK_VERSION)"

clean:
	@if exist "apps\web\dist" rmdir /s /q "apps\web\dist"
	@if exist "dist\release" rmdir /s /q "dist\release"

clean-all: clean
	@if exist "dist\packs" rmdir /s /q "dist\packs"
	@if exist "target" rmdir /s /q "target"

else

help:
	@printf '%s\n' \
		'PoE2 Foundry Makefile targets' \
		'' \
		'Setup and DataPack:' \
		'  make install           Install workspace JS dependencies' \
		'  make datapack          Compile and verify DataPack into $(PACK_DIR)' \
		'  make datapack-verify   Compile and verify DataPack integrity' \
		'' \
		'Development:' \
		'  make dev               Start p2f-server + web dev server together' \
		'  make dev-server        Run p2f-server on http://$(SERVER_HOST):$(SERVER_PORT)' \
		'  make dev-web           Run @p2f/web Vite dev server on http://localhost:$(WEB_PORT)' \
		'  make dev-desktop       Launch Tauri desktop dev app (devUrl: http://localhost:5173)' \
		'' \
		'Build and Packaging:' \
		'  make build             Build datapack, web, server, and cli' \
		'  make build-web         Build @p2f/web frontend bundle' \
		'  make build-server      Build release p2f-server binary' \
		'  make build-cli         Build release p2f-cli binary' \
		'  make build-desktop-bin Build @p2f/web and production poe2-foundry.exe (embedded dist)' \
		'  make install-desktop   Build production exe, stop running app, replace, restart (Windows only)' \
		'  make build-desktop     Build @p2f/web and Tauri NSIS installer' \
		'  make package-portable  Package Windows portable ZIP (Windows only)' \
		'' \
		'Checks and Tests:' \
		'  make test              Run typecheck, test-web, test-rust, and test-desktop' \
		'  make typecheck         Run TypeScript typecheck across workspace' \
		'  make test-web          Run JS/TS tests across workspace' \
		'  make test-rust         Run Rust workspace tests' \
		'  make test-desktop      Run Tauri desktop crate tests' \
		'' \
		'Cleanup:' \
		'  make clean             Remove apps/web/dist and dist/release (keeps dist/packs, target)' \
		'  make clean-all         Run clean plus remove dist/packs and target (destructive)' \
		'' \
		'Variables (override via VAR=value):' \
		'  PACK_VERSION=$(PACK_VERSION)  PACK_DIR=$(PACK_DIR)' \
		'  SERVER_HOST=$(SERVER_HOST)  SERVER_PORT=$(SERVER_PORT)  WEB_PORT=$(WEB_PORT)' \
		'  PYTHON=$(PYTHON)  PNPM=$(PNPM)'

dev-web:
	P2F_API_TARGET="http://$(SERVER_HOST):$(SERVER_PORT)" P2F_WEB_PORT="$(WEB_PORT)" $(PNPM) --filter @p2f/web dev

dev:
	@set -e; \
	if [ ! -f "$(PACK_DIR)/core.sqlite" ]; then \
		echo "Missing $(PACK_DIR)/core.sqlite — run 'make datapack' first." >&2; \
		exit 1; \
	fi; \
	server_pid=""; \
	cleanup() { \
		if [ -n "$$server_pid" ] && kill -0 "$$server_pid" 2>/dev/null; then \
			kill "$$server_pid" 2>/dev/null || true; \
			wait "$$server_pid" 2>/dev/null || true; \
		fi; \
	}; \
	trap cleanup EXIT INT TERM; \
	cargo run --locked -p p2f-server -- --host "$(SERVER_HOST)" --port "$(SERVER_PORT)" --pack-dir "$(PACK_DIR)" & \
	server_pid=$$!; \
	echo "Waiting for p2f-server at http://$(SERVER_HOST):$(SERVER_PORT)/api/v1/health ..."; \
	ready=0; \
	for _ in $$(seq 1 60); do \
		if ! kill -0 "$$server_pid" 2>/dev/null; then \
			echo "p2f-server exited unexpectedly." >&2; \
			exit 1; \
		fi; \
		if command -v curl >/dev/null 2>&1 && curl -sf "http://$(SERVER_HOST):$(SERVER_PORT)/api/v1/health" >/dev/null; then \
			ready=1; \
			break; \
		fi; \
		sleep 1; \
	done; \
	if [ "$$ready" -ne 1 ]; then \
		echo "Timed out waiting for p2f-server health check." >&2; \
		exit 1; \
	fi; \
	P2F_API_TARGET="http://$(SERVER_HOST):$(SERVER_PORT)" P2F_WEB_PORT="$(WEB_PORT)" $(PNPM) --filter @p2f/web dev

dev-desktop:
	cd apps/desktop/src-tauri && cargo tauri dev

build-desktop: build-web
	cd apps/desktop/src-tauri && cargo tauri build --bundles nsis

install-desktop:
	@echo "install-desktop targets Windows only (runs tools/install-desktop.ps1)." >&2
	@exit 1

package-portable:
	@echo "package-portable targets Windows only (runs apps/desktop/scripts/package-portable-windows.ps1)." >&2
	@exit 1

clean:
	rm -rf apps/web/dist dist/release

clean-all: clean
	rm -rf dist/packs target

endif

install:
	$(PNPM) install

datapack:
	$(PYTHON) pipeline/compile_datapack.py --output $(PACK_DIR) --verify

datapack-verify:
	$(PYTHON) pipeline/compile_datapack.py --output $(PACK_DIR) --verify

dev-server:
	cargo run --locked -p p2f-server -- --host $(SERVER_HOST) --port $(SERVER_PORT) --pack-dir $(PACK_DIR)

build-web:
	$(PNPM) --filter @p2f/web build

build-server:
	cargo build --release --locked -p p2f-server

build-cli:
	cargo build --release --locked -p p2f-cli

build-desktop-bin: build-web
	cargo build --release --manifest-path apps/desktop/src-tauri/Cargo.toml --features tauri/custom-protocol --locked

build: datapack build-web build-server build-cli

typecheck:
	$(PNPM) -r typecheck

test-web:
	$(PNPM) -r test

test-rust:
	cargo test --workspace --locked

test-desktop:
	cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked

test: typecheck test-web test-rust test-desktop
