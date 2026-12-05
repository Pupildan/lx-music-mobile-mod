package cn.toside.music.mobile.streampipe;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.Arguments;

import java.io.InputStream;
import java.io.OutputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

/**
 * 原生流式管道：把一个远程 HTTP(S) 资源直接转发（PUT）到 WebDAV。
 * 边读音源边写入 WebDAV，使用固定小缓冲 + chunked 流式，内存占用恒定（不整文件缓冲），
 * 全程不在本地磁盘产生任何临时文件。
 */
public class StreamPipeModule extends ReactContextBaseJavaModule {

  private static final int BUFFER_SIZE = 8192;
  private static final int CONNECT_TIMEOUT = 20000;
  private static final int READ_TIMEOUT = 60000;

  private final ReactApplicationContext reactContext;

  public StreamPipeModule(ReactApplicationContext reactContext) {
    super(reactContext);
    this.reactContext = reactContext;
  }

  @Override
  public String getName() {
    return "StreamPipe";
  }

  /**
   * 把 sourceUrl 的内容流式 PUT 到 webdavUrl。
   * @param sourceUrl   音源直链
   * @param webdavUrl   WebDAV 目标完整 URL（已含路径）
   * @param authHeader  WebDAV Authorization 头（可为 null）
   * @param promise     resolve { sourceStatus, webdavStatus }
   */
  @ReactMethod
  public void pipe(String sourceUrl, String webdavUrl, String authHeader, final Promise promise) {
    new Thread(new Runnable() {
      @Override
      public void run() {
        HttpURLConnection sourceConn = null;
        HttpURLConnection putConn = null;
        try {
          // 1. 连接音源
          URL src = new URL(sourceUrl);
          sourceConn = (HttpURLConnection) (sourceUrl.startsWith("https") ? openHttps(src) : src.openConnection());
          sourceConn.setConnectTimeout(CONNECT_TIMEOUT);
          sourceConn.setReadTimeout(READ_TIMEOUT);
          sourceConn.setRequestMethod("GET");
          int sourceStatus = sourceConn.getResponseCode();
          if (sourceStatus < 200 || sourceStatus >= 300) {
            WritableMap err = Arguments.createMap();
            err.putInt("sourceStatus", sourceStatus);
            err.putString("error", "音源拉取失败(" + sourceStatus + ")");
            promise.resolve(err);
            return;
          }

          InputStream in = sourceConn.getInputStream();

          // 2. 连接 WebDAV，PUT + chunked 流式
          URL dst = new URL(webdavUrl);
          putConn = (HttpURLConnection) (webdavUrl.startsWith("https") ? openHttps(dst) : dst.openConnection());
          putConn.setConnectTimeout(CONNECT_TIMEOUT);
          putConn.setReadTimeout(READ_TIMEOUT);
          putConn.setRequestMethod("PUT");
          putConn.setDoOutput(true);
          putConn.setRequestProperty("Content-Type", "application/octet-stream");
          if (authHeader != null && !authHeader.isEmpty()) {
            putConn.setRequestProperty("Authorization", authHeader);
          }
          // chunked 模式：不预先计算长度，边读边写，内存恒定
          putConn.setChunkedStreamingMode(BUFFER_SIZE);

          OutputStream out = putConn.getOutputStream();
          byte[] buffer = new byte[BUFFER_SIZE];
          int read;
          while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
          }
          out.flush();
          out.close();
          in.close();

          int webdavStatus = putConn.getResponseCode();

          WritableMap result = Arguments.createMap();
          result.putInt("sourceStatus", sourceStatus);
          result.putInt("webdavStatus", webdavStatus);
          promise.resolve(result);
        } catch (Exception e) {
          promise.reject("PIPE_ERROR", e.getMessage(), e);
        } finally {
          if (sourceConn != null) sourceConn.disconnect();
          if (putConn != null) putConn.disconnect();
        }
      }
    }).start();
  }

  /**
   * 带元数据的流式直传：边读音源边写 ID3v2 / FLAC 元数据 + 内嵌封面，再流其余音频。
   * @param params { sourceUrl, webdavUrl, authHeader, title, artist, album, track, coverUrl, kind }
   *               kind: "mp3" | "flac"
   */
  @ReactMethod
  public void pipeWithMeta(final com.facebook.react.bridge.ReadableMap params, final Promise promise) {
    new Thread(new Runnable() {
      @Override
      public void run() {
        HttpURLConnection sourceConn = null;
        HttpURLConnection putConn = null;
        try {
          String sourceUrl = params.getString("sourceUrl");
          String webdavUrl = params.getString("webdavUrl");
          String authHeader = params.hasKey("authHeader") && !params.isNull("authHeader") ? params.getString("authHeader") : null;
          String title = params.hasKey("title") && !params.isNull("title") ? params.getString("title") : "";
          String artist = params.hasKey("artist") && !params.isNull("artist") ? params.getString("artist") : "";
          String album = params.hasKey("album") && !params.isNull("album") ? params.getString("album") : "";
          int track = params.hasKey("track") && !params.isNull("track") ? params.getInt("track") : 0;
          String coverUrl = params.hasKey("coverUrl") && !params.isNull("coverUrl") ? params.getString("coverUrl") : null;
          String kind = params.hasKey("kind") && !params.isNull("kind") ? params.getString("kind") : "mp3";

          // 1. 拉取封面字节（小图，内存可控）
          byte[] coverBytes = null;
          String mime = "image/jpeg";
          if (coverUrl != null && !coverUrl.isEmpty()) {
            try {
              HttpURLConnection cconn = (HttpURLConnection) (coverUrl.startsWith("https")
                ? openHttps(new URL(coverUrl)) : new URL(coverUrl).openConnection());
              cconn.setConnectTimeout(CONNECT_TIMEOUT);
              cconn.setReadTimeout(30000);
              cconn.setRequestMethod("GET");
              if (cconn.getResponseCode() >= 200 && cconn.getResponseCode() < 300) {
                String ct = cconn.getContentType();
                if (ct != null && ct.contains("png")) mime = "image/png";
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                InputStream cin = cconn.getInputStream();
                byte[] buf = new byte[8192];
                int r;
                long total = 0;
                while ((r = cin.read(buf)) != -1 && total < 2_000_000) { bos.write(buf, 0, r); total += r; }
                cin.close();
                coverBytes = bos.toByteArray();
              }
              cconn.disconnect();
            } catch (Exception ignored) {}
          }

          // 2. 连接音源
          URL src = new URL(sourceUrl);
          sourceConn = (HttpURLConnection) (sourceUrl.startsWith("https") ? openHttps(src) : src.openConnection());
          sourceConn.setConnectTimeout(CONNECT_TIMEOUT);
          sourceConn.setReadTimeout(READ_TIMEOUT);
          sourceConn.setRequestMethod("GET");
          int sourceStatus = sourceConn.getResponseCode();
          if (sourceStatus < 200 || sourceStatus >= 300) {
            WritableMap err = Arguments.createMap();
            err.putInt("sourceStatus", sourceStatus);
            err.putString("error", "音源拉取失败(" + sourceStatus + ")");
            promise.resolve(err);
            return;
          }
          InputStream in = sourceConn.getInputStream();

          // 3. 准备元数据字节
          byte[] metaBytes = null;
          byte[] flacVorbis = null;
          byte[] flacPicture = null;
          boolean isFlac = "flac".equalsIgnoreCase(kind);
          if (isFlac) {
            MetadataWriter.FlacMeta fm = MetadataWriter.buildFlacMeta(title, artist, album, track, coverBytes, mime);
            flacVorbis = fm.vorbisComment;
            flacPicture = fm.picture;
          } else {
            metaBytes = MetadataWriter.buildId3v2(title, artist, album, track, coverBytes, mime);
          }

          // 4. 连接 WebDAV
          URL dst = new URL(webdavUrl);
          putConn = (HttpURLConnection) (webdavUrl.startsWith("https") ? openHttps(dst) : dst.openConnection());
          putConn.setConnectTimeout(CONNECT_TIMEOUT);
          putConn.setReadTimeout(READ_TIMEOUT);
          putConn.setRequestMethod("PUT");
          putConn.setDoOutput(true);
          putConn.setRequestProperty("Content-Type", "application/octet-stream");
          if (authHeader != null && !authHeader.isEmpty()) putConn.setRequestProperty("Authorization", authHeader);
          putConn.setChunkedStreamingMode(BUFFER_SIZE);
          OutputStream out = putConn.getOutputStream();

          // 5. 写元数据
          if (isFlac) {
            // FLAC 结构：fLaC(4) + 元数据块头(4) + 块内容...
            // 原音源已是合法 FLAC，需：读 fLaC+STREAMINFO 块 → 改写 last 标志 → 追加我们的 Vorbis/PICTURE → 续传剩余音频
            byte[] srcHead = new byte[42]; // fLaC(4) + 块头(4) + STREAMINFO(34)
            int headLen = readFully(in, srcHead, 0, 42);
            if (headLen < 42 || srcHead[0] != 'f' || srcHead[1] != 'L' || srcHead[2] != 'a' || srcHead[3] != 'C') {
              throw new Exception("FLAC 头读取失败");
            }
            // 原 STREAMINFO 块头在 srcHead[4..7]，长度应为 34；把 last-metadata 标志置 1（后面还有我们的块，但我们的 PICTURE 块是最后一块，
            // 所以这里 STREAMINFO 必须标为"非最后"=0x00，由 PICTURE 块(0x80)收尾）
            srcHead[4] = (byte) 0x00; // 非最后，类型0(STREAMINFO)，长度保持 34
            out.write(srcHead, 0, 42);

            // Vorbis Comment（非最后，除非没有 picture）
            if (flacVorbis != null) {
              flacVorbis[0] = (byte) (flacPicture != null ? 0x04 : 0x84); // 非最后(type4) 或 最后(0x80|type4)
              out.write(flacVorbis);
            }
            if (flacPicture != null) out.write(flacPicture); // 最后块(0x80 已设置)
          } else {
            // MP3: ID3v2 附加在文件头
            if (metaBytes != null) out.write(metaBytes);
          }

          // 6. 流式写剩余音频（FLAC 已读过 fLaC+STREAMINFO 38 字节，MP3 从原始头开始）
          byte[] buffer = new byte[BUFFER_SIZE];
          int read;
          while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
          out.flush();
          out.close();
          in.close();

          int webdavStatus = putConn.getResponseCode();
          WritableMap result = Arguments.createMap();
          result.putInt("sourceStatus", sourceStatus);
          result.putInt("webdavStatus", webdavStatus);
          promise.resolve(result);
        } catch (Exception e) {
          promise.reject("PIPE_META_ERROR", e.getMessage(), e);
        } finally {
          if (sourceConn != null) sourceConn.disconnect();
          if (putConn != null) putConn.disconnect();
        }
      }
    }).start();
  }

  /** 从输入流尽可能读满 len 字节，返回实际读取数 */
  private static int readFully(InputStream in, byte[] target, int offset, int len) throws Exception {
    int total = 0;
    while (total < len) {
      int r = in.read(target, offset + total, len - total);
      if (r < 0) break;
      total += r;
    }
    return total;
  }

  private HttpURLConnection openHttps(URL url) throws Exception {
    HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
    return conn;
  }
}
