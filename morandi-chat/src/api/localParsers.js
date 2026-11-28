const MAX_EXTRACT_CHARS = 200000;
const MAX_PDF_PAGES = 300;
const MAX_OFFICE_ITEMS = 500;
const MAX_VIDEO_FRAMES = 6;
const MAX_FRAME_WIDTH = 1280;

function truncate(text, limit = MAX_EXTRACT_CHARS) {
  const clean = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit)}\n\n（内容过长，已截断）`;
}

function parseXml(text, fileName) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    throw new Error(`${fileName} 的 XML 结构损坏`);
  }
  return doc;
}

function elementsByLocalName(root, name) {
  return Array.from(root.getElementsByTagNameNS("*", name));
}

function textFromNodes(root, name = "t") {
  return elementsByLocalName(root, name)
    .map((node) => node.textContent || "")
    .join("");
}

async function loadZip(file) {
  const { default: JSZip } = await import("jszip");
  return JSZip.loadAsync(await file.arrayBuffer());
}

async function extractDocx(file) {
  const zip = await loadZip(file);
  const entry = zip.file("word/document.xml");
  if (!entry) throw new Error("不是有效的 DOCX 文件");

  const xml = parseXml(await entry.async("string"), "DOCX");
  const paragraphs = elementsByLocalName(xml, "p")
    .map((paragraph) => textFromNodes(paragraph).trim())
    .filter(Boolean);

  return truncate(paragraphs.join("\n"));
}

async function extractSpreadsheet(file) {
  const zip = await loadZip(file);
  const sharedEntry = zip.file("xl/sharedStrings.xml");
  const shared = [];

  if (sharedEntry) {
    const sharedXml = parseXml(await sharedEntry.async("string"), "XLSX");
    for (const item of elementsByLocalName(sharedXml, "si")) {
      shared.push(textFromNodes(item));
    }
  }

  const sheetEntries = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => {
      const ai = Number(a.match(/sheet(\d+)\.xml/)?.[1] || 0);
      const bi = Number(b.match(/sheet(\d+)\.xml/)?.[1] || 0);
      return ai - bi;
    })
    .slice(0, MAX_OFFICE_ITEMS);

  if (!sheetEntries.length) throw new Error("不是有效的 XLSX 文件");

  const sheets = [];
  for (let index = 0; index < sheetEntries.length; index++) {
    const sheetName = sheetEntries[index];
    const xml = parseXml(
      await zip.file(sheetName).async("string"),
      `XLSX/${sheetName}`,
    );
    const lines = [];

    for (const row of elementsByLocalName(xml, "row")) {
      const cells = [];
      for (const cell of elementsByLocalName(row, "c")) {
        const type = cell.getAttribute("t");
        const valueNode = elementsByLocalName(cell, "v")[0];
        const value = valueNode?.textContent || "";

        if (type === "s") {
          cells.push(shared[Number(value)] || "");
        } else if (type === "inlineStr") {
          cells.push(textFromNodes(cell));
        } else {
          cells.push(value);
        }
      }
      if (cells.some(Boolean)) lines.push(cells.join("\t"));
    }

    if (lines.length) sheets.push(`工作表 ${index + 1}\n${lines.join("\n")}`);
  }

  if (!sheets.length) throw new Error("XLSX 中没有可提取的单元格文本");
  return truncate(sheets.join("\n\n"));
}

async function extractPptx(file) {
  const zip = await loadZip(file);
  const slideEntries = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const ai = Number(a.match(/slide(\d+)\.xml/)?.[1] || 0);
      const bi = Number(b.match(/slide(\d+)\.xml/)?.[1] || 0);
      return ai - bi;
    })
    .slice(0, MAX_OFFICE_ITEMS);

  if (!slideEntries.length) throw new Error("不是有效的 PPTX 文件");

  const slides = [];
  for (let index = 0; index < slideEntries.length; index++) {
    const xml = parseXml(
      await zip.file(slideEntries[index]).async("string"),
      `PPTX/${slideEntries[index]}`,
    );
    const lines = elementsByLocalName(xml, "p")
      .map((paragraph) => textFromNodes(paragraph).trim())
      .filter(Boolean);
    if (lines.length) slides.push(`幻灯片 ${index + 1}\n${lines.join("\n")}`);
  }

  if (!slides.length) throw new Error("PPTX 中没有可提取的文本");
  return truncate(slides.join("\n\n"));
}

async function extractPdf(file) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const workerModule = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;

  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false,
    useWorkerFetch: false,
  });
  const pdf = await task.promise;
  const pages = [];
  const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES);

  try {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) pages.push(`第 ${pageNumber} 页\n${text}`);
    }
  } finally {
    await task.destroy();
  }

  if (!pages.length) {
    throw new Error("PDF 中没有可提取文本；扫描版 PDF 请先做 OCR");
  }
  return truncate(pages.join("\n\n"));
}

export async function extractLocalDocument(file, extension) {
  const ext = String(extension || "").toLowerCase();
  if (ext === "pdf") return extractPdf(file);
  if (ext === "docx") return extractDocx(file);
  if (ext === "xlsx") return extractSpreadsheet(file);
  if (ext === "pptx") return extractPptx(file);
  throw new Error("不支持该文档格式");
}

function waitForMedia(target, event) {
  return new Promise((resolve, reject) => {
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("视频无法解码，或浏览器不支持该视频格式"));
    };
    const cleanup = () => {
      target.removeEventListener(event, onEvent);
      target.removeEventListener("error", onError);
    };
    target.addEventListener(event, onEvent, { once: true });
    target.addEventListener("error", onError, { once: true });
  });
}

async function seekVideo(video, time) {
  if (Math.abs(video.currentTime - time) < 0.01) return;
  const seeked = waitForMedia(video, "seeked");
  video.currentTime = time;
  await seeked;
}

export async function extractVideoFrames(file) {
  if (typeof document === "undefined") throw new Error("当前环境无法提取视频帧");

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    await waitForMedia(video, "loadedmetadata");
    if (video.readyState < 2) await waitForMedia(video, "loadeddata");

    const duration =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const frameCount = Math.min(MAX_VIDEO_FRAMES, Math.max(3, Math.ceil(duration / 8)));
    const scale = Math.min(1, MAX_FRAME_WIDTH / Math.max(video.videoWidth || 1, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((video.videoWidth || MAX_FRAME_WIDTH) * scale));
    canvas.height = Math.max(1, Math.round((video.videoHeight || 720) * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("浏览器无法创建视频抽帧画布");

    const frames = [];
    for (let index = 0; index < frameCount; index++) {
      const time = duration * ((index + 0.5) / frameCount);
      await seekVideo(video, time);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({
        time,
        dataUrl: canvas.toDataURL("image/jpeg", 0.82),
      });
    }
    return { frames, duration };
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
