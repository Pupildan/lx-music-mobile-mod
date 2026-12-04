# lx-music-mobile 魔改版 · 交接文档

> 基于官方 [lyswhut/lx-music-mobile](https://github.com/lyswhut/lx-music-mobile) v1.9.4（versionCode 81）二次开发。
> 仓库：https://github.com/Pupildan/lx-music-mobile-mod（公开）
> 包名：`com.lxmusic.mod`（与官方版共存）

---

## 一、在原项目基础上实现了什么

### 1. 整歌单一键下载（核心功能）

**入口**：在线歌单详情页底栏新增第 4 个按钮「下载歌单」（`src/screens/SonglistDetail/ActionBar.tsx`）。

**流程**（`src/core/music/batchDownload.ts`）：
1. 点按钮 → 确认弹窗（显示歌曲数）→ 开始
2. 申请存储权限（失败直接报错返回）
3. 在公共下载目录建**一层歌单文件夹**（以歌单名命名）
4. 逐首处理：
   - 解析音频直链：**音质从高到低逐级递减**（`flac24bit → flac → 320k → 192k → 128k`），单源失败后**跨源匹配**（`getOtherSource`）
   - 下载封面 `<歌名 - 歌手>.jpg`
   - 下载音频 `<歌名 - 歌手>.mp3/.flac`
   - 下载歌词 `<歌名 - 歌手>.lrc`（带翻译按时间轴合并）
   - WebDAV 启用时上传三件套
5. 任一环节失败计入失败数并继续下一首，不整单中断；同名冲突文件名加 `(2)/(3)`

**目录结构（按用户要求只建一层）**：
```
/Download/<歌单名>/
  ├── 周杰伦 - 晴天.mp3
  ├── 周杰伦 - 晴天.lrc
  ├── 周杰伦 - 晴天.jpg
  └── ...
```

### 2. WebDAV 上传（可选）

**配置入口**：设置 → 同步 → WebDAV（`src/screens/Home/Views/Setting/settings/Sync/WebDAV.tsx`）
- 开关 + 地址 + 用户名 + 密码 + 测试连接按钮
- 音质偏好下拉

**实现**（`src/utils/webdav.ts`）：极简 WebDAV 客户端
- `mkcolDeep`：逐级建目录（MKCOL）
- `uploadFile`：**本地读 base64 → XHR raw body PUT**（600s 长超时）
- `deleteResource`：删除远程资源（探针清理用）
- `testWebDAV`：PROPFIND 检测连通性
- Basic 认证，30s 请求超时

**上传路径**：`<填写的WebDAV地址>/<歌单名>/<文件名>`，用户填的 URL 就是根。

### 3. 首页「下载中」进度页

**入口**：首页抽屉菜单新增「下载中」（`nav_download`，`src/screens/Home/Vertical/DrawerNav.tsx`）。

**页面**（`src/screens/Download/index.tsx`）：独立屏幕（`lxm.DownloadScreen`），实时显示
- 歌单名、进度条、`currentIndex/total`
- 当前歌曲 + 音质 + 当前步骤（封面/音频/歌词/探针）
- 成功/失败计数、WebDAV 首个错误详情
- 停止按钮（`cancelBatchDownload`）+ 返回

**状态机制**：`src/store/batchDownload/`（state + hook），通过 `global.state_event.batchDownloadUpdated` 广播。

### 4. 交互修复

- 批量下载弹窗**可关闭**（原来 `closeBtn={false}` 卡死用户）——右上角 X + 关闭按钮
- 关掉弹窗后台继续下载，进度在「下载中」页看

### 5. 包名修改（共存）

`android/app/build.gradle` 的 `applicationId` 改为 `com.lxmusic.mod`，JS 侧 `APP_PROVIDER_NAME`（`src/config/constant.ts`）同步改为 `com.lxmusic.mod.provider`。`namespace`/Java 目录保持 `cn.toside.music.mobile` 不动（只影响代码路径，不影响运行时身份）。

---

## 二、踩过的坑（重点！）

### 坑 1：本地 aarch64 环境无法构建 Android APK ⚠️⚠️⚠️

**现象**：开发机是 Android 手机上的 Ubuntu proot（aarch64），全套 Android 构建工具链（aapt2 / cmake / ninja / NDK clang / hermesc）都是 x86-64 二进制。

**踩坑过程**：
- hermesc 静态链接，`qemu-x86_64-static` 直接能跑 → 写 wrapper 接入 gradle
- aapt2 动态链接，需 `qemu -L /opt/amd64root` 提供 loader；AGP 校验 override 路径必须以 `aapt2` 结尾
- cmake/ninja 同理，SDK 二进制本体换成 qemu wrapper
- NDK clang 能跑通交叉编译，但整体慢到不可用

**结论**：**本地别试图构建，直接走 GitHub Actions 云构建**（`.github/workflows/build-debug-apk.yml`，构建 arm64-v8a debug APK）。本地 aarch64 专属的 wrapper（`android/hermesc-wrapper.sh`、`qemu-tools/`、`aapt2-override/`）已 gitignore，不影响 CI（CI 的 x86_64 runner 用默认工具链）。`build.gradle` 里 `hermesCommand` 用 `os.arch` 判断只在 aarch64 生效。

**CI 签名**：`signingConfigs` 原本在配置阶段无条件读 `keystore.properties`（CI 没有→崩）。已加存在性判断，缺失时回退到入库的 `debug.keystore`。

### 坑 2：整单下载全失败（目录建不出来）

**现象**：进度条跑到 100% 但一首没下、连文件夹都没建、还全部计为失败。

**根因（三重叠加）**：
1. 建目录用了 `react-native-file-system` 的 `FileSystem.mkdir`（走 SAF/content URI），喂 `/storage/emulated/0/Download/...` 普通绝对路径**建不出来**
2. **从没申请存储权限**，公共下载目录写不了
3. 失败被 `catch {}` 静默吞掉，进度条照样跑满 → 假装成功

**修复**：
- 改用 `react-native-fs` 的 `RNFS.mkdir`（支持普通绝对路径）
- 开始前 `await requestStoragePermission()`，失败报错返回
- 失败如实计入 failCount 并在进度页显示

### 坑 3：WebDAV 上传全失败 — ENOENT

**现象**：下载全成功，但 133 首上传全失败，进度页只显示"失败 N 首"看不到原因。

**排查**：真实报错被 `console.log` 吞进日志。改成把首个错误透出到进度页后，看到：
```
ENOENT: no such file or directory, open 'http://192.168.x.x:5005/歌单名/.webdav_probe_xxx.tmp'
```
本地文件 `open()` 失败，但路径却是远程 http URL → `RNFS.uploadFiles` 的 `binaryStreamOnly` 模式在原生层把远程 URL 当本地路径读了。

**修复**：抛弃 `RNFS.uploadFiles`，改用 `RNFS.readFile(path, 'base64')` 读文件 + XHR raw body PUT。

### 坑 4：WebDAV 上传 405（**当前未解决**）🔴

**现象**：修完 ENOENT 后，探针上传返回 **405 Method Not Allowed**。请求已打到服务器（不再是本地 ENOENT），但服务器拒绝了 PUT。

**已排除**：
- 不是本地文件问题（ENOENT 已修）
- `binaryStreamOnly` raw body 方向正确
- 探针文件路径是 `<歌单名>/.webdav_probe_<ts>.tmp`（文件而非目录），`mkcolDeep` 已先建好歌单目录

**待排查方向**：
1. **服务器类型**：端口 5005（疑似群晖 DSM / Alist / 某网盘 WebDAV 网关）。部分网关对 PUT 有限制或需特定 Content-Type
2. **URL 编码**：歌单名是中文，`joinUrl` 会对每段 `encodeURIComponent`。个别服务器对百分号编码路径的 PUT 处理异常 → 试试纯英文歌单名/目录
3. **Content-Type**：当前固定发 `application/octet-stream`，个别服务器挑剔（如要求 `audio/mpeg`）
4. **PUT 是否被禁**：用 curl 直接对同一 URL 发 PUT 复现，确认是服务端策略还是客户端请求构造问题
5. **先建目录后 PUT**：确认 `mkcolDeep` 真的成功（405 也可能是 MKCOL 静默失败后 PUT 到不存在目录）

**调试建议**：用同一 WebDAV 账号在 PC 上用 curl 复现：
```bash
curl -v -u user:pass -T 本地文件 "http://192.168.x.x:5005/歌单名/test.mp3"
```
看返回码，定位是服务器策略还是客户端问题。

### 坑 5：错误文案 `{num}` 占位符未填

探针失败时误用了带 `{num}` 的整单统计文案 `batch_download_webdav_error`，且没传插值参数 → 界面显示字面 `{num}`。已改用探针专用文案 `batch_download_probe_failed`。

### 坑 6：浅克隆无法直接 push

本地是官方仓库的浅克隆（graft 引用了本地不存在的对象），push 会报 `remote unpack failed`。**解决**：把工作区 tar 到独立目录建全新 git 仓库推送。现用持久推送库 `/root/workspace/.lxmm-push`（基于远端 fetch + soft reset 做增量，保留历史）。

### 坑 7：GitHub artifact 下载慢

Actions 产物走 API 单连接下载很慢（几分钟）。**解决**：写多线程分片下载脚本 `/root/workspace/mt_download.sh`（解析 302 到 Azure blob 后对 blob 并行 Range 请求，16 线程 ~20-36s 拉完 28MB）。

---

## 三、关键文件清单

| 文件 | 作用 |
|---|---|
| `src/core/music/batchDownload.ts` | 批量下载核心编排 |
| `src/utils/webdav.ts` | WebDAV 客户端（MKCOL/PUT/DELETE/PROPFIND） |
| `src/store/batchDownload/state.ts` + `hook.ts` | 下载状态 + 订阅 |
| `src/screens/SonglistDetail/ActionBar.tsx` | 下载歌单按钮 |
| `src/screens/SonglistDetail/BatchDownloadModal.tsx` | 可关闭弹窗 |
| `src/screens/SonglistDetail/listAction.ts` | `handleBatchDownload` 入口 |
| `src/screens/Download/index.tsx` | 「下载中」进度页 |
| `src/screens/Home/Views/Setting/settings/Sync/WebDAV.tsx` | WebDAV 设置 |
| `src/navigation/` | `DOWNLOAD_SCREEN` / `pushDownloadScreen` / 注册 |
| `src/config/constant.ts` | `nav_download` 菜单项 + `APP_PROVIDER_NAME` |
| `.github/workflows/build-debug-apk.yml` | CI 构建 arm64 debug APK |

---

## 四、下一步（待办）

1. **解决 WebDAV 405**（见坑 4，最高优先级）——按调试建议用 curl 复现定位
2. 上传成功后考虑**自动删除本地中转文件**（省手机空间，用户目标是进 WebDAV 不占本地）
3. 长期可考虑**流式直传 WebDAV**（不落本地盘，改动大）
4. 应用内「检查更新」仍拉官方 APK（包名不同装不上），测试期忽略

---

*文档生成时间：2026-12-04*
