// JPEG -> JPEG XL and back, byte for byte. The only two calls Rodoslov needs from libjxl.
// Both return the size of the result, kept in `out` until the next call, or a negative error code.
#include <cstddef>
#include <cstdint>
#include <vector>

#include <jxl/decode.h>
#include <jxl/encode.h>

static std::vector<uint8_t> out;

extern "C" {

const uint8_t* result() { return out.data(); }

int pack(const uint8_t* jpeg, size_t size, int effort) {
  JxlEncoder* enc = JxlEncoderCreate(nullptr);
  if (!enc) return -1;
  int code = -2;
  do {
    // the container is needed: it carries what is left of the JPEG besides the picture
    if (JxlEncoderUseContainer(enc, JXL_TRUE) != JXL_ENC_SUCCESS) break;
    if (JxlEncoderStoreJPEGMetadata(enc, JXL_TRUE) != JXL_ENC_SUCCESS) break;
    JxlEncoderFrameSettings* settings = JxlEncoderFrameSettingsCreate(enc, nullptr);
    if (JxlEncoderFrameSettingsSetOption(settings, JXL_ENC_FRAME_SETTING_EFFORT, effort) != JXL_ENC_SUCCESS) break;
    if (JxlEncoderAddJPEGFrame(settings, jpeg, size) != JXL_ENC_SUCCESS) { code = -3; break; }
    JxlEncoderCloseInput(enc);
    out.assign(size / 2 + 4096, 0);
    size_t used = 0;
    for (;;) {
      uint8_t* next = out.data() + used;
      size_t left = out.size() - used;
      const JxlEncoderStatus s = JxlEncoderProcessOutput(enc, &next, &left);
      used = static_cast<size_t>(next - out.data());
      if (s == JXL_ENC_NEED_MORE_OUTPUT) { out.resize(out.size() * 2); continue; }
      if (s == JXL_ENC_SUCCESS) { out.resize(used); code = static_cast<int>(used); }
      break;
    }
  } while (false);
  JxlEncoderDestroy(enc);
  return code;
}

int unpack(const uint8_t* jxl, size_t size) {
  JxlDecoder* dec = JxlDecoderCreate(nullptr);
  if (!dec) return -1;
  int code = -2;
  size_t used = 0;
  bool jpeg = false;
  out.assign(size + size / 2 + 4096, 0);
  if (JxlDecoderSubscribeEvents(dec, JXL_DEC_JPEG_RECONSTRUCTION | JXL_DEC_FULL_IMAGE) == JXL_DEC_SUCCESS &&
      JxlDecoderSetInput(dec, jxl, size) == JXL_DEC_SUCCESS) {
    JxlDecoderCloseInput(dec);
    for (;;) {
      const JxlDecoderStatus s = JxlDecoderProcessInput(dec);
      if (s == JXL_DEC_JPEG_RECONSTRUCTION) {
        jpeg = true;
        if (JxlDecoderSetJPEGBuffer(dec, out.data(), out.size()) != JXL_DEC_SUCCESS) break;
      } else if (s == JXL_DEC_JPEG_NEED_MORE_OUTPUT) {
        used = out.size() - JxlDecoderReleaseJPEGBuffer(dec);
        out.resize(out.size() * 2);
        if (JxlDecoderSetJPEGBuffer(dec, out.data() + used, out.size() - used) != JXL_DEC_SUCCESS) break;
      } else if (s == JXL_DEC_FULL_IMAGE || s == JXL_DEC_SUCCESS) {
        if (!jpeg) { code = -3; break; }
        used = out.size() - JxlDecoderReleaseJPEGBuffer(dec);
        out.resize(used);
        code = static_cast<int>(used);
        break;
      } else {
        // also JXL_DEC_NEED_IMAGE_OUT_BUFFER: a picture that did not come from a JPEG
        break;
      }
    }
  }
  JxlDecoderDestroy(dec);
  return code;
}

}  // extern "C"
