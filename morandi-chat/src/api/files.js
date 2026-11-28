// 附件处理全部在浏览器本地完成，不依赖服务商的 /files 上传接口：
// - 图片：读取为 base64 data URL 放进多模态 content
// - 视频：本地抽取关键帧，作为多模态图片发送（不把原视频传给第三方存储）
// - 文档：纯文本直接读取；PDF/DOCX/XLSX/PPTX 在浏览器内解析为文本
// - 音频与旧版二进制 Office（doc/xls/ppt）暂不支持，明确提示用户转换格式

import { getProvider } from "./providers";
import { extractLocalDocument, extractVideoFrames } from "./localParsers";

const IMAGE_EXT = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif"];
const VIDEO_EXT = ["mp4", "mpeg", "mpg", "mov", "avi", "flv", "webm", "wmv", "3gp", "3gpp"];
const AUDIO_EXT = ["mp3", "wav", "m4a", "flac", "aac", "ogg", "oga", "wma", "amr"];
// 可本地读取的纯文本类（任何服务商都能用文本注入方式处理）
const TEXT_EXT = [
  "txt", "md", "csv", "json", "log", "html", "htm", "yaml", "yml", "ini", "conf",
  "go", "h", "c", "cpp", "cxx", "cc", "cs", "java", "js", "jsx", "ts", "tsx", "css",
  "jsp", "php", "py", "asp", "xml", "sql", "sh", "bat", "vue",
];
const DOC_EXT = [
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "dot", "epub", "mobi", ...TEXT_EXT,
];
const LOCAL_DOC_EXT = ["pdf", "docx", "xlsx", "pptx"];
const LEGACY_DOC_EXT = ["doc", "xls", "ppt", "dot", "epub", "mobi"];

const MAX_VIDEO_MB = 90; // 本地解码大视频会占用较多内存，保留 90MB 上限
const MAX_FILE_MB = 100;
const MAX_TEXT_CHARS = 200000; // 本地文本注入上限，避免上下文爆炸

export function kindOf(file) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (file.type?.startsWith("image/") || IMAGE_EXT.includes(ext)) return "image";
  if (file.type?.startsWith("video/") || VIDEO_EXT.includes(ext)) return "video";
  if (file.type?.startsWith("audio/") || AUDIO_EXT.includes(ext)) return "audio";
  if (DOC_EXT.includes(ext)) return "doc";
  return "unknown";
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

function readAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("文件读取失败"));
    reader.readAsText(file);
  });
}

function extOf(file) {
  return (file.name.split(".").pop() || "").toLowerCase();
}

function localProcessError(file, error) {
  const raw = String(error?.message || error || "未知错误");
  if (/password/i.test(raw)) {
    return new Error(`文件「${file.name}」有密码保护，请解锁后重试`);
  }
  return new Error(`文件「${file.name}」本地处理失败：${raw}`);
}

/**
 * 预处理全部附件（按服务商能力分流）
 * @param {File[]} files
 * @param {{provider:string, baseURL:string, apiKey:string}} config 当前激活档案
 * @param {(hint:string)=>void} onHint 进度提示
 * @returns {Promise<{parts:Array, systemMessages:Array, skipped:Array<{name:string,reason:string}>}>}
 */
export async function prepareAttachments(files, config, onHint) {
  const caps = getProvider(config.provider).caps;
  const parts = [];
  const systemMessages = [];
  const skipped = [];

  for (const file of files) {
    const kind = kindOf(file);
    const ext = extOf(file);
    const mb = file.size / 1024 / 1024;

    if (kind === "audio") {
      skipped.push({ name: file.name, reason: "当前模型暂不支持音频理解" });
      continue;
    }
    if (kind === "unknown") {
      skipped.push({ name: file.name, reason: "不支持的文件格式" });
      continue;
    }
    if (kind === "video") {
      if (!caps.video) {
        skipped.push({ name: file.name, reason: "当前服务商暂不支持视频理解（仅 Kimi 支持）" });
        continue;
      }
      if (mb > MAX_VIDEO_MB) {
        skipped.push({ name: file.name, reason: `视频超过 ${MAX_VIDEO_MB}MB 上限` });
        continue;
      }
    }
    if (mb > MAX_FILE_MB) {
      skipped.push({ name: file.name, reason: `文件超过 ${MAX_FILE_MB}MB 上限` });
      continue;
    }

    if (kind === "image") {
      onHint?.(`正在读取图片 ${file.name}`);
      const url = await readAsDataURL(file);
      parts.push({ type: "image_url", image_url: { url } });
    } else if (kind === "video") {
      onHint?.(`正在本地提取视频关键帧 ${file.name}`);
      let extracted;
      try {
        extracted = await extractVideoFrames(file);
      } catch (error) {
        throw localProcessError(file, error);
      }
      const { frames, duration } = extracted;
      systemMessages.push({
        role: "system",
        content:
          `用户上传了视频《${file.name}》（约 ${duration.toFixed(1)} 秒）。` +
          `原视频仅在浏览器本地处理，以下是按时序抽取的 ${frames.length} 帧关键画面，` +
          "请结合画面回答；不要假设未出现在画面中的动作或对话。",
      });
      frames.forEach((frame) => {
        parts.push({ type: "image_url", image_url: { url: frame.dataUrl } });
      });
    } else if (TEXT_EXT.includes(ext)) {
      // 其他服务商：纯文本类本地读取后直接注入
      onHint?.(`正在读取文件 ${file.name}`);
      let text = await readAsText(file);
      if (text.length > MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS) + "\n\n（文件过长，已截断）";
      }
      systemMessages.push({
        role: "system",
        content: `用户上传了文件《${file.name}》，以下是该文件的完整内容，请据此回答用户的问题：\n\n${text}`,
      });
    } else if (LOCAL_DOC_EXT.includes(ext)) {
      onHint?.(`正在浏览器内解析 ${file.name}`);
      let text;
      try {
        text = await extractLocalDocument(file, ext);
      } catch (error) {
        throw localProcessError(file, error);
      }
      systemMessages.push({
        role: "system",
        content: `用户上传了文件《${file.name}》，以下是浏览器本地提取的内容，请据此回答用户的问题：\n\n${text}`,
      });
    } else if (LEGACY_DOC_EXT.includes(ext)) {
      skipped.push({
        name: file.name,
        reason: "旧版 Office/电子书格式无法在浏览器内可靠解析，请另存为 DOCX、XLSX、PPTX 或 PDF",
      });
    } else {
      skipped.push({ name: file.name, reason: "不支持该文件格式" });
    }
  }

  return { parts, systemMessages, skipped };
}
