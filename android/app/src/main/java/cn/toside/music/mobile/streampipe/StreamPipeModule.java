package cn.toside.music.mobile.streampipe;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.Arguments;

import java.io.InputStream;
import java.io.OutputStream;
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

  private HttpURLConnection openHttps(URL url) throws Exception {
    HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
    return conn;
  }
}
