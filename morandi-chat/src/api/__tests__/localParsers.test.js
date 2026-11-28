import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { extractLocalDocument } from "../localParsers";

async function zipFile(name, entries, type) {
  const zip = new JSZip();
  Object.entries(entries).forEach(([path, content]) => zip.file(path, content));
  const bytes = await zip.generateAsync({ type: "uint8array" });
  return new File([bytes], name, { type });
}

describe("extractLocalDocument", () => {
  it("extracts paragraph text from DOCX without a network request", async () => {
    const file = await zipFile(
      "notes.docx",
      {
        "word/document.xml": `<?xml version="1.0"?>
          <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:body>
              <w:p><w:r><w:t>第一段</w:t></w:r></w:p>
              <w:p><w:r><w:t>第二段</w:t></w:r></w:p>
            </w:body>
          </w:document>`,
      },
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );

    await expect(extractLocalDocument(file, "docx")).resolves.toContain("第一段\n第二段");
  });

  it("extracts shared strings and worksheet values from XLSX", async () => {
    const file = await zipFile(
      "table.xlsx",
      {
        "xl/sharedStrings.xml": `<?xml version="1.0"?>
          <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <si><t>姓名</t></si><si><t>分数</t></si><si><t>张三</t></si>
          </sst>`,
        "xl/worksheets/sheet1.xml": `<?xml version="1.0"?>
          <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <sheetData>
              <row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row>
              <row><c t="s"><v>2</v></c><c><v>95</v></c></row>
            </sheetData>
          </worksheet>`,
      },
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );

    const text = await extractLocalDocument(file, "xlsx");
    expect(text).toContain("姓名\t分数");
    expect(text).toContain("张三\t95");
  });

  it("extracts slide text from PPTX in slide order", async () => {
    const file = await zipFile(
      "slides.pptx",
      {
        "ppt/slides/slide2.xml": `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>第二页</a:t></a:r></a:p></p:sld>`,
        "ppt/slides/slide1.xml": `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>第一页</a:t></a:r></a:p></p:sld>`,
      },
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );

    const text = await extractLocalDocument(file, "pptx");
    expect(text.indexOf("第一页")).toBeLessThan(text.indexOf("第二页"));
  });

  it("extracts searchable text from PDF", async () => {
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    globalThis.pdfjsWorker = worker;
    const base64 =
      "JVBERi0xLjcKJcK1wrYKJSBXcml0dGVuIGJ5IE11UERGIDEuMjguMgoKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFIvSW5mbzw8L1Byb2R1Y2VyKE11UERGIDEuMjguMik+Pj4+CmVuZG9iagoKMiAwIG9iago8PC9UeXBlL1BhZ2VzL0NvdW50IDEvS2lkc1s0IDAgUl0+PgplbmRvYmoKCjMgMCBvYmoKPDwvRm9udDw8L2hlbHYgNSAwIFI+Pj4+CmVuZG9iagoKNCAwIG9iago8PC9UeXBlL1BhZ2UvTWVkaWFCb3hbMCAwIDU5NSA4NDJdL1JvdGF0ZSAwL1Jlc291cmNlcyAzIDAgUi9QYXJlbnQgMiAwIFIvQ29udGVudHNbNiAwIFJdPj4KZW5kb2JqCgo1IDAgb2JqCjw8L1R5cGUvRm9udC9TdWJ0eXBlL1R5cGUxL0Jhc2VGb250L0hlbHZldGljYS9FbmNvZGluZy9XaW5BbnNpRW5jb2Rpbmc+PgplbmRvYmoKCjYgMCBvYmoKPDwvTGVuZ3RoIDk0L0ZpbHRlci9GbGF0ZURlY29kZT4+CnN0cmVhbQp42g3IKw6AQAwFQN9T9Aa0u91XBEGQYHAkdQTFJwgQGM7PZtzQS0OQslTKnthdOB5qruP+WJXj5KWzDScyFFuSImaGJFA3t3oZLXYUHG5J6hTPbv0aE41BM/0twBXWCmVuZHN0cmVhbQplbmRvYmoKCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA0MiAwMDAwMCBuIAowMDAwMDAwMTIwIDAwMDAwIG4gCjAwMDAwMDAxNzIgMDAwMDAgbiAKMDAwMDAwMDIxMyAwMDAwMCBuIAowMDAwMDAwMzIwIDAwMDAwIG4gCjAwMDAwMDA0MDkgMDAwMDAgbiAKCnRyYWlsZXIKPDwvU2l6ZSA3L1Jvb3QgMSAwIFIvSURbPDc2NUZDMjg3QzI5M0MzQTFDM0I5MkU1OTUzQzJBMkMzPjxBQ0JGNjVCNzgyNjAwRUM4RjMwQzA3NDcyMzIwN0YzOT5dPj4Kc3RhcnR4cmVmCjU3MQolJUVPRgo=";
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const file = new File([bytes], "sample.pdf", { type: "application/pdf" });

    await expect(extractLocalDocument(file, "pdf")).resolves.toContain(
      "Local PDF attachment test",
    );
  });
});
