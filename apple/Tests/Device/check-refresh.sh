#!/bin/bash
# TEST only. Run from apple/ with an otherwise idle Mac build slot.
set -eu -o pipefail
umask 077
work="$(mktemp -d "${TMPDIR:-/tmp}/dayfold-refresh-TEST.XXXXXXXX")"
trap 'rm -f "$work/DeviceMailbox.swift" "$work/refresh"; rmdir "$work"' EXIT
cat Shared/Device/DeviceMailbox.swift Tests/Device/ConcurrentRefresh.swift > "$work/DeviceMailbox.swift"
sdk="$(xcrun --sdk macosx --show-sdk-path)"
xcrun swiftc -swift-version 5 -parse-as-library -D DAYFOLD_ENGINE_TEST \
    -import-objc-header Shared/InboxBridge.h -Xcc "-I$sdk/usr/include/libxml2" -lxml2 \
    $(find Shared -name '*.swift' ! -name DayfoldApp.swift ! -name DeviceMailbox.swift) \
    "$work/DeviceMailbox.swift" -o "$work/refresh"
"$work/refresh" "$(dirname "$PWD")"
