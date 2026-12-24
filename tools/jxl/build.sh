#!/bin/sh
# Builds assets/jxl.wasm from a pinned libjxl. Needed only to change the packer: the result is in the repo.
# usage: tools/jxl/build.sh <emsdk dir> <libjxl checkout> <build dir>
#   emsdk 7.0.5; libjxl v0.13.0 (5a7da83447212fe4900fc29ce97430b881caa67e)
#   with submodules third_party/brotli, third_party/highway, third_party/skcms
set -eu
here=$(cd "$(dirname "$0")" && pwd)
emsdk=$(cd "$1" && pwd); jxl=$(cd "$2" && pwd); mkdir -p "$3"; out=$(cd "$3" && pwd)
[ "$(git -C "$jxl" rev-parse HEAD)" = 5a7da83447212fe4900fc29ce97430b881caa67e ] || { echo 'libjxl must be at v0.13.0' >&2; exit 1; }
. "$emsdk/emsdk_env.sh" >/dev/null 2>&1
flags='-O3 -msimd128'
emcmake cmake -S "$jxl" -B "$out" -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS="$flags" -DCMAKE_CXX_FLAGS="$flags" \
  -DBUILD_TESTING=OFF -DBUILD_SHARED_LIBS=OFF -DJPEGXL_ENABLE_TOOLS=OFF -DJPEGXL_ENABLE_DOXYGEN=OFF -DJPEGXL_ENABLE_MANPAGES=OFF \
  -DJPEGXL_ENABLE_BENCHMARK=OFF -DJPEGXL_ENABLE_EXAMPLES=OFF -DJPEGXL_ENABLE_JNI=OFF -DJPEGXL_ENABLE_SJPEG=OFF -DJPEGXL_ENABLE_OPENEXR=OFF \
  -DJPEGXL_ENABLE_JPEGLI=OFF -DJPEGXL_ENABLE_SKCMS=ON -DJPEGXL_ENABLE_TRANSCODE_JPEG=ON -DJPEGXL_BUNDLE_LIBPNG=OFF
cmake --build "$out" --parallel "${JOBS:-6}" --target jxl jxl_cms
em++ $flags -fno-exceptions "$here/transcode.cc" -I"$jxl/lib/include" -I"$out/lib/include" \
  $(find "$out" -name 'libjxl.a') $(find "$out" -name 'libjxl_cms.a') $(find "$out" -name 'libhwy.a') \
  $(find "$out" -name 'libbrotlienc.a') $(find "$out" -name 'libbrotlidec.a') $(find "$out" -name 'libbrotlicommon.a') \
  --no-entry -sSTANDALONE_WASM -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=4GB -sINITIAL_MEMORY=32MB -sSTACK_SIZE=1MB \
  -sEXPORTED_FUNCTIONS=_pack,_unpack,_result,_malloc,_free -o "$here/../../assets/jxl.wasm"
ls -l "$here/../../assets/jxl.wasm"
