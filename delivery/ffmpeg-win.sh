#!/bin/bash
# Cross-compile the Windows x64 ffmpeg the release ships, with a static LAME and zlib — docs/RELEASE.md#the-ffmpeg-builds.
# usage: ffmpeg-win.sh <work-dir>; run on Ubuntu with mingw-w64 and nasm, the binary lands at <work-dir>/out/ffmpeg.exe.
set -euxo pipefail

work=${1:?usage: ffmpeg-win.sh <work-dir>}
: "${FFMPEG_VERSION:?}" "${FFMPEG_SHA256:?}" "${LAME_VERSION:?}" "${LAME_SHA256:?}" "${ZLIB_VERSION:?}" "${ZLIB_SHA256:?}"

host=x86_64-w64-mingw32
prefix=$work/prefix
mkdir -p "$work/src" "$work/out" "$prefix"
jobs=$(nproc)

fetch() {
  curl -fsSL --retry 5 --retry-delay 10 -o "$2" "$1"
  echo "$3  $2" | sha256sum -c -
}
fetch "https://downloads.sourceforge.net/project/lame/lame/$LAME_VERSION/lame-$LAME_VERSION.tar.gz" "$work/src/lame.tar.gz" "$LAME_SHA256"
fetch "https://github.com/madler/zlib/releases/download/v$ZLIB_VERSION/zlib-$ZLIB_VERSION.tar.gz" "$work/src/zlib.tar.gz" "$ZLIB_SHA256"
fetch "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" "$work/src/ffmpeg.tar.xz" "$FFMPEG_SHA256"
tar -xzf "$work/src/lame.tar.gz" -C "$work/src"
tar -xzf "$work/src/zlib.tar.gz" -C "$work/src"
tar -xJf "$work/src/ffmpeg.tar.xz" -C "$work/src"

cd "$work/src/lame-$LAME_VERSION"
# LAME 3.100's shipped configure recognises no gcc version (its pattern lost its brackets) and builds -O0,
# so pass the flags its configure.in intends.
CFLAGS="-O3 -fomit-frame-pointer -ffast-math" ./configure --host=$host --prefix="$prefix" --enable-static --disable-shared --disable-frontend --disable-dependency-tracking \
  || { tail -n 60 config.log; exit 1; }
grep -Eq '^CFLAGS =.*[[:space:]]-O(2|3|fast)([[:space:]]|$)' Makefile \
  || { echo "::error::LAME is configured without optimisation: $(grep '^CFLAGS =' Makefile)"; exit 1; }
make -j"$jobs"
make install

cd "$work/src/zlib-$ZLIB_VERSION"
CC=$host-gcc AR=$host-ar RANLIB=$host-ranlib ./configure --static --prefix="$prefix"
make -j"$jobs" libz.a
make install

cd "$work/src/ffmpeg-$FFMPEG_VERSION"
./configure \
  --arch=x86_64 \
  --target-os=mingw32 \
  --cross-prefix=$host- \
  --pkg-config=false \
  --disable-autodetect \
  --enable-libmp3lame \
  --enable-schannel \
  --enable-zlib \
  --extra-cflags="-I$prefix/include" \
  --extra-ldflags="-L$prefix/lib -static" \
  --disable-shared \
  --enable-static \
  --disable-ffprobe \
  --disable-ffplay \
  --disable-doc \
  --disable-debug \
  || { tail -n 60 ffbuild/config.log; exit 1; }
make -j"$jobs"
cp ffmpeg.exe "$work/out/ffmpeg.exe"
