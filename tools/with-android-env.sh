#!/usr/bin/env bash
# Runs a command with the repository-local Java and Android SDK configured.
set -euo pipefail
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
export JAVA_HOME="$ROOT/.toolchains/jdk-17"
export ANDROID_HOME="$ROOT/.toolchains/android-sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
# Keep wrapper distributions and Gradle caches reproducible and inside the repository.
export GRADLE_USER_HOME="$ROOT/.gradle"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"
exec "$@"
