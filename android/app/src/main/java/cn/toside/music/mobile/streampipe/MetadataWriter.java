package cn.toside.music.mobile.streampipe;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 音频元数据生成器：为流式直传构造可前置写入的元数据字节。
 * - MP3：ID3v2.3 标签（TIT2/TPE1/TALB/TRCK + APIC 内嵌封面），附加在文件头前
 * - FLAC：Vorbis Comment + PICTURE 元数据块，插在 "fLaC" 标记之后
 * 标签内容使用 UTF-8，兼容中文歌名/歌手。
 */
public final class MetadataWriter {

  private MetadataWriter() {}

  /** 生成 ID3v2.3 标签字节（含内嵌封面），失败返回 null */
  public static byte[] buildId3v2(String title, String artist, String album, int track, byte[] cover, String mime) {
    try {
      ByteArrayOutputStream frames = new ByteArrayOutputStream();
      writeTextFrame(frames, "TIT2", title);
      writeTextFrame(frames, "TPE1", artist);
      writeTextFrame(frames, "TALB", album);
      if (track > 0) writeTextFrame(frames, "TRCK", String.valueOf(track));
      if (cover != null && cover.length > 0) writeApicFrame(frames, cover, mime != null ? mime : "image/jpeg");
      byte[] frameBytes = frames.toByteArray();
      byte[] header = buildId3Header(frameBytes.length);
      byte[] out = new byte[header.length + frameBytes.length];
      System.arraycopy(header, 0, out, 0, header.length);
      System.arraycopy(frameBytes, 0, out, header.length, frameBytes.length);
      return out;
    } catch (Exception e) {
      return null;
    }
  }

  private static void writeTextFrame(ByteArrayOutputStream out, String id, String text) throws Exception {
    if (text == null || text.isEmpty()) return;
    byte[] idBytes = id.getBytes(StandardCharsets.ISO_8859_1);
    byte[] textBytes = text.getBytes(StandardCharsets.UTF_8);
    ByteArrayOutputStream frame = new ByteArrayOutputStream();
    frame.write(idBytes);
    int size = textBytes.length + 1;
    frame.write(new byte[] {
      (byte) ((size >> 24) & 0xFF), (byte) ((size >> 16) & 0xFF),
      (byte) ((size >> 8) & 0xFF), (byte) (size & 0xFF)
    });
    frame.write(0x00); // flags 第1字节
    frame.write(0x00); // flags 第2字节（ID3v2.3 帧头为 ID4+size4+flags2）
    frame.write(0x03); // UTF-8 编码
    frame.write(textBytes);
    out.write(frame.toByteArray());
  }

  private static void writeApicFrame(ByteArrayOutputStream out, byte[] cover, String mime) throws Exception {
    byte[] mimeBytes = mime.getBytes(StandardCharsets.ISO_8859_1);
    ByteArrayOutputStream data = new ByteArrayOutputStream();
    data.write(0x03); // UTF-8
    data.write(mimeBytes);
    data.write(0x00); // 分隔符
    data.write(0x03); // 图片类型：封面(front cover)
    data.write(new byte[] { 0x00 }); // 空描述 + 终止符
    data.write(cover);
    byte[] dataBytes = data.toByteArray();
    out.write("APIC".getBytes(StandardCharsets.ISO_8859_1));
    out.write(new byte[] {
      (byte) ((dataBytes.length >> 24) & 0xFF), (byte) ((dataBytes.length >> 16) & 0xFF),
      (byte) ((dataBytes.length >> 8) & 0xFF), (byte) (dataBytes.length & 0xFF)
    });
    out.write(0x00);
    out.write(0x00);
    out.write(dataBytes);
  }

  private static byte[] buildId3Header(int bodySize) {
    // 同步安全整数：每字节只用 7 bit
    byte[] out = new byte[10];
    out[0] = 'I'; out[1] = 'D'; out[2] = '3';
    out[3] = 3; out[4] = 0; out[5] = 0; // v2.3, flags
    out[6] = (byte) ((bodySize >> 21) & 0x7F);
    out[7] = (byte) ((bodySize >> 14) & 0x7F);
    out[8] = (byte) ((bodySize >> 7) & 0x7F);
    out[9] = (byte) (bodySize & 0x7F);
    return out;
  }

  /**
   * 生成 FLAC 元数据块（Vorbis Comment + PICTURE），插在 "fLaC" 之后。
   * 注意：需把原 STREAMINFO 块的 last-metadata-block 标志改掉，由调用方处理。
   * 返回 { vorbisBytes, pictureBytes } 供流中依次写入。
   */
  public static FlacMeta buildFlacMeta(String title, String artist, String album, int track, byte[] cover, String mime) throws IOException {
    FlacMeta meta = new FlacMeta();
    meta.vorbisComment = buildVorbisComment(title, artist, album, track);
    if (cover != null && cover.length > 0) {
      meta.picture = buildPictureBlock(cover, mime != null ? mime : "image/jpeg");
    }
    return meta;
  }

  public static final class FlacMeta {
    public byte[] vorbisComment;
    public byte[] picture;
  }

  private static byte[] buildVorbisComment(String title, String artist, String album, int track) throws IOException {
    List<String> tags = new ArrayList<>();
    if (title != null && !title.isEmpty()) tags.add("TITLE=" + title);
    if (artist != null && !artist.isEmpty()) tags.add("ARTIST=" + artist);
    if (album != null && !album.isEmpty()) tags.add("ALBUM=" + album);
    if (track > 0) tags.add("TRACKNUMBER=" + track);
    ByteArrayOutputStream vendor = new ByteArrayOutputStream();
    byte[] vendorBytes = "reference libFLAC 1.3.2".getBytes(StandardCharsets.UTF_8);
    writeLE32(vendor, vendorBytes.length);
    vendor.write(vendorBytes);
    writeLE32(vendor, tags.size());
    for (String tag : tags) {
      byte[] tb = tag.getBytes(StandardCharsets.UTF_8);
      writeLE32(vendor, tb.length);
      vendor.write(tb);
    }
    byte[] body = vendor.toByteArray();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(0x04); // 最后一块标志（PICTURE 会在后面追加时改写）
    out.write(0x00); // 类型 4 = Vorbis Comment
    writeBE24(out, body.length);
    out.write(body);
    return out.toByteArray();
  }

  private static byte[] buildPictureBlock(byte[] cover, String mime) throws IOException {
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    writeBE32(body, 3); // 图片类型：封面
    byte[] mimeBytes = mime.getBytes(StandardCharsets.UTF_8);
    writeBE32(body, mimeBytes.length);
    body.write(mimeBytes);
    byte[] desc = "cover".getBytes(StandardCharsets.UTF_8);
    writeBE32(body, desc.length);
    body.write(desc);
    writeBE32(body, 0); // width 未知
    writeBE32(body, 0); // height 未知
    writeBE32(body, 0); // 色深
    writeBE32(body, 0); // 颜色数
    writeBE32(body, cover.length);
    body.write(cover);
    byte[] bodyBytes = body.toByteArray();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(0x86); // last-metadata(0x80) + 类型6(PICTURE) = 0x86
    writeBE24(out, bodyBytes.length);
    out.write(bodyBytes);
    return out.toByteArray();
  }

  private static void writeLE32(ByteArrayOutputStream out, int v) throws IOException {
    out.write(v & 0xFF);
    out.write((v >> 8) & 0xFF);
    out.write((v >> 16) & 0xFF);
    out.write((v >> 24) & 0xFF);
  }

  private static void writeBE32(ByteArrayOutputStream out, int v) throws IOException {
    out.write((v >> 24) & 0xFF);
    out.write((v >> 16) & 0xFF);
    out.write((v >> 8) & 0xFF);
    out.write(v & 0xFF);
  }

  private static void writeBE24(ByteArrayOutputStream out, int v) throws IOException {
    out.write((v >> 16) & 0xFF);
    out.write((v >> 8) & 0xFF);
    out.write(v & 0xFF);
  }
}
