#!/usr/bin/env bash
# Installs an isolated Android build toolchain under this repository. No sudo required.
set -euo pipefail

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
TOOLS="$ROOT/.toolchains"
DOWNLOADS="$TOOLS/downloads"
JDK="$TOOLS/jdk-17"
SDK="$TOOLS/android-sdk"
JDK_ARCHIVE="$DOWNLOADS/temurin-17.tar.gz"
SDK_ARCHIVE="$DOWNLOADS/android-commandline-tools.zip"

mkdir -p "$DOWNLOADS" "$TOOLS"

if [ ! -x "$JDK/bin/java" ]; then
  echo "Downloading Eclipse Temurin JDK 17..."
  curl --fail --location --retry 3 --retry-delay 2 \
    "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse" \
    --output "$JDK_ARCHIVE"
  rm -rf "$JDK"
  mkdir -p "$JDK"
  tar -xzf "$JDK_ARCHIVE" -C "$JDK" --strip-components=1
fi

if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "Downloading Android command-line tools..."
  curl --fail --location --retry 3 --retry-delay 2 \
    "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" \
    --output "$SDK_ARCHIVE"
  rm -rf "$SDK/cmdline-tools/latest"
  mkdir -p "$SDK/cmdline-tools/latest"
  unzip -q -o "$SDK_ARCHIVE" -d "$SDK/cmdline-tools/latest.tmp"
  mv "$SDK/cmdline-tools/latest.tmp/cmdline-tools/"* "$SDK/cmdline-tools/latest/"
  rm -rf "$SDK/cmdline-tools/latest.tmp"
fi

export JAVA_HOME="$JDK"
export ANDROID_HOME="$SDK"
export ANDROID_SDK_ROOT="$SDK"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"

echo "Installing Android SDK platform and build tools..."
yes | sdkmanager --sdk_root="$SDK" --licenses >/dev/null
sdkmanager --sdk_root="$SDK" "platform-tools" "platforms;android-35" "build-tools;35.0.0"

echo "Toolchain ready: $JDK and $SDK"
