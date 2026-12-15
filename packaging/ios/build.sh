#!/bin/bash
# Produce a device archive. Signing/provisioning is a separate local operation.
set -euo pipefail
cd "$(dirname "$0")/../.."
platform=aarch64-apple-ios
export RUSTUP_TOOLCHAIN="$(sed -n 's/^channel = "\([^"]*\)"/\1/p' rust-toolchain.toml)"
export IPHONEOS_DEPLOYMENT_TARGET=16.0
xcodebuild -version
sdk="$(xcrun --sdk iphoneos --show-sdk-path)"
rustup toolchain install "$RUSTUP_TOOLCHAIN" --profile minimal --target "$platform" --no-self-update
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-"$PWD/target"}"
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$HOME/.cargo=/cargo"$'\x1f'"--remap-path-prefix=$PWD=/windlane"
version="$(sed -n '/^\[package\]$/,/^\[/s/^version = "\([^"]*\)"/\1/p' Cargo.toml)"
test "$version" = "$(plutil -extract CFBundleShortVersionString raw packaging/ios/Info.plist)"
cargo build --locked --release -p windlane-mobile --target "$platform"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
bundle="$scratch/Payload/Windlane.app"
mkdir -p "$bundle" release
xcrun --sdk iphoneos swiftc -swift-version 5 -target arm64-apple-ios16.0 -sdk "$sdk" \
  -module-name Windlane -O -import-objc-header modules/mobile/windlane.h \
  packaging/ios/main.swift "$CARGO_TARGET_DIR/$platform/release/libwindlane_mobile.a" \
  -framework UIKit -framework Foundation -framework WebKit -framework Security \
  -framework SystemConfiguration -framework CoreFoundation -liconv -lresolv -lz \
  -o "$bundle/Windlane"
cp packaging/ios/Info.plist "$bundle/Info.plist"
for size in 40 60; do
  for scale in 2 3; do
    px=$((size * scale))
    sips -z "$px" "$px" packaging/brand/mobile.png \
      --out "$bundle/AppIcon${size}x${size}@${scale}x.png" >/dev/null
  done
done
plutil -lint "$bundle/Info.plist"
file "$bundle/Windlane"
xcrun lipo "$bundle/Windlane" -verify_arch arm64
xcrun vtool -show-build "$bundle/Windlane"
otool -L "$bundle/Windlane"
out="$PWD/release/windlane-v$version-ios-unsigned.ipa"
ditto -c -k --norsrc --keepParent "$scratch/Payload" "$out"
unzip -t "$out"
