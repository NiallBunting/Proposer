#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ndk="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/27.1.12297006}"
export PATH="$ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin:$PATH"
export CC_aarch64_linux_android=aarch64-linux-android26-clang
export AR_aarch64_linux_android=llvm-ar
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"
args=()
if [[ ! -d "$(rustc --print sysroot)/lib/rustlib/aarch64-linux-android/lib" ]]; then
  # Homebrew Rust ships the standard library sources instead of rustup targets.
  export RUSTC_BOOTSTRAP=1
  args+=(-Zbuild-std=std,panic_abort)
fi
cargo build --manifest-path transport/Cargo.toml --locked --lib --target aarch64-linux-android "${args[@]}"
mkdir -p android/native/arm64-v8a
llvm-strip transport/target/aarch64-linux-android/debug/libproposer_link.so -o android/native/arm64-v8a/libproposer_link.so
"${GRADLE:-gradle}" -p android assembleDebug
