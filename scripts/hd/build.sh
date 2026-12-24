#!/usr/bin/env bash
# Build FFmpeg, the PPSSPP core and the web UI. Runs on Linux, WSL, or inside
# the emscripten/emsdk container that upstream CI uses.
# Usage: scripts/hd/build.sh [--core-only|--ui-only]
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
core=$root/deps/ppsspp-wasm
version=$(cat .emscripten-version)
jobs=${JOBS:-$(nproc)}
mode=${1:-all}

# Upstream leaves the browser main thread with Emscripten's default 64 KiB
# stack. Translating a post-processing shader needs about 79 KiB, so enabling
# any post shader corrupted memory and hung the page. See docs/FEASIBILITY.md.
stack_flags="-sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576"

if [ "$mode" != --ui-only ]; then
  [ -f "$core/CMakeLists.txt" ] || { echo "Missing $core. Run scripts/setup.ps1 -ForBuild first." >&2; exit 1; }
  if ! emcc --version 2>/dev/null | head -1 | grep -q " $version "; then
    sdk=$root/.toolchain/emsdk
    [ -d "$sdk" ] || git clone --depth 1 https://github.com/emscripten-core/emsdk.git "$sdk"
    "$sdk/emsdk" install "$version"
    "$sdk/emsdk" activate "$version"
    # shellcheck disable=SC1091
    source "$sdk/emsdk_env.sh"
  fi
  for tool in cmake ninja make python3; do
    command -v "$tool" >/dev/null || { echo "Missing build tool: $tool" >&2; exit 1; }
  done
  # The emsdk image has its own cmake first in PATH; upstream CI uses the system one.
  cmake=$( [ -x /usr/bin/cmake ] && echo /usr/bin/cmake || command -v cmake )
  # Keep the upstream checkout pinned and clean between builds.
  sources=(UI/GameSettingsScreen.cpp Core/Util/PPGeDraw.cpp SDL/SDLMain.cpp Core/HW/GranularMixer.cpp Core/HW/GranularMixer.h Common/GPU/OpenGL/GLQueueRunner.cpp UI/NativeApp.cpp UI/EmuScreen.cpp CMakeLists.txt
    Common/GPU/OpenGL/GLQueueRunner.h Common/GPU/OpenGL/GLRenderManager.cpp GPU/Common/FramebufferManagerCommon.cpp GPU/Common/FramebufferManagerCommon.h
    ppsspp_config.h Core/Config.cpp Core/MIPS/IR/IRInterpreter.cpp Core/MIPS/IR/IRJit.cpp ext/at3_standalone/atrac3plusdsp.cpp
    GPU/GLES/GPU_GLES.cpp GPU/GLES/GPU_GLES.h GPU/GLES/ShaderManagerGLES.cpp
    Common/MemArenaPosix.cpp Core/Dialog/PSPSaveDialog.cpp GPU/Common/TextureCacheCommon.cpp GPU/Common/TextureReplacer.cpp GPU/Common/TextureReplacer.h assets/lang/zh_TW.ini)
  original=$(mktemp -d)
  for file in "${sources[@]}"; do
    cp "$core/$file" "$original/"
  done
  restore_sources() {
    for file in "${sources[@]}"; do
      mv "$original/${file##*/}" "$core/$file"
    done
    rmdir "$original"
    rm -f "$core/SDL/WasmPanel.cpp" "$core/SDL/WasmTitle.h"
  }
  trap restore_sources EXIT
  git -C "$core" apply --unidiff-zero --ignore-space-change "$root"/patches/hd-{resolution,dialog,audio,panel,readback,simd,shaders,save-dialog,audio-thread,pause,session,title}.patch
  WASM_FFMPEG_JOBS=$jobs bash scripts/build-ffmpeg-wasm.sh "$core"
  make -C "$core" wasm-release-config CMAKE="$cmake"
  emcmake "$cmake" -S "$core" -B "$core/build-wasm-release" -DWASM_ENABLE_LTO=OFF \
    -DUSE_FFMPEG=ON -DFFMPEG_DIR="$core/build-ffmpeg-wasm/install" \
    -DCMAKE_EXE_LINKER_FLAGS="$stack_flags"
  "$cmake" --build "$core/build-wasm-release" -j"$jobs"
fi

if [ "$mode" != --core-only ]; then
  command -v npm >/dev/null || { echo "Missing Node.js/npm; UI not built" >&2; exit 1; }
  npm --prefix wasm-page ci
  npm --prefix wasm-page run build
fi
echo "Build finished."
