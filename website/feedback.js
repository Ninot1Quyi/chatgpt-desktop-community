const english = new URLSearchParams(location.search).get("lang") === "en";
const t = (zh, en) => english ? en : zh;
const form = document.querySelector("#report");
const submit = form.querySelector("button[type=submit]");
const receipt = document.querySelector("#receipt");
const issue = document.querySelector("#issue");
const refresh = document.querySelector("#refresh");
const error = document.querySelector("#error");
const receiptKey = "community-feedback-receipt";
let timer;
let id;
let previous;
const attachments = [];
const picker = document.querySelector("#files");
const attach = document.querySelector("#attach");
const thumbnails = document.querySelector("#thumbnails");
const fileError = document.querySelector("#file-error");

function renderImages() {
  const hasImage = attachments.length > 0;
  form.elements.description.required = !hasImage;
  form.elements.description.minLength = hasImage ? 0 : 10;
  attach.disabled = attachments.length >= 3 || submit.disabled;
  thumbnails.replaceChildren();
  attachments.forEach(({ url }, i) => {
    const tile = document.createElement("figure");
    const preview = new Image();
    preview.src = url;
    preview.alt = t("截图 ", "Screenshot ") + (i + 1);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", t("移除", "Remove ") + preview.alt);
    remove.addEventListener("click", () => {
      if (submit.disabled) return;
      URL.revokeObjectURL(url);
      attachments.splice(i, 1);
      fileError.hidden = true;
      renderImages();
      attach.focus();
    });
    tile.append(preview, remove);
    thumbnails.append(tile);
  });
}

function addImages(files) {
  if (submit.disabled) return;
  fileError.hidden = true;
  for (const file of files) {
    let message;
    if (attachments.length >= 3) message = t("最多添加 3 张图片。", "Up to three images per report.");
    else if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      message = t("支持 PNG、JPEG 和 WebP 图片。", "Use PNG, JPEG or WebP images.");
    } else if (!file.size || file.size > 5 * 1024 * 1024) {
      message = t("请选择不超过 5 MB 的有效图片。", "Choose an image up to 5 MB.");
    }
    if (message) {
      fileError.textContent = message;
      fileError.hidden = false;
    } else {
      attachments.push({ file, url: URL.createObjectURL(file) });
    }
  }
  renderImages();
}

attach.addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
  addImages(picker.files);
  picker.value = "";
});
form.addEventListener("paste", event => {
  const files = event.clipboardData?.files;
  if (!files?.length) return;
  event.preventDefault();
  addImages(files);
});
form.addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  form.classList.add("dropping");
});
form.addEventListener("dragleave", event => {
  if (!form.contains(event.relatedTarget)) form.classList.remove("dropping");
});
form.addEventListener("drop", event => {
  form.classList.remove("dropping");
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  addImages(event.dataTransfer.files);
});

if (english) {
  document.documentElement.lang = "en";
  document.title = "Report an issue · ChatGPT Desktop Community";
  for (const item of document.querySelectorAll("[data-en]")) item.textContent = item.dataset.en;
  for (const item of document.querySelectorAll("[data-placeholder]")) item.placeholder = item.dataset.placeholder;
  for (const link of document.querySelectorAll(".home")) link.href = "./?lang=en";
}

async function post(path, data) {
  const multipart = data instanceof FormData;
  const response = await fetch("./api/feedback" + path, {
    method: "POST",
    headers: multipart ? {} : { "Content-Type": "application/json" },
    body: multipart ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(multipart ? 90000 : 15000),
  });
  if (!response.ok) throw new Error(String(response.status));
  const result = await response.json();
  if (result.status !== "queued" && !(result.status === "created" && Number.isSafeInteger(result.number))) {
    throw new Error("invalid response");
  }
  return result;
}

function showReceipt(result) {
  clearTimeout(timer);
  const created = result.status === "created";
  form.hidden = true;
  receipt.hidden = false;
  receipt.querySelector("h2").textContent = created
    ? t("GitHub Issue 已创建", "GitHub issue created")
    : t("反馈已收到，正在排队", "Report queued");
  receipt.querySelector("p").textContent = created
    ? t("你可以在 GitHub 查看处理进度或补充说明。", "You can follow up or add details on GitHub.")
    : t("正在等待 GitHub 处理，无需重复提交。此页会自动更新，也可以稍后在此标签页查看。", "Waiting for GitHub. No need to submit again. This page updates automatically.");
  refresh.hidden = created;
  issue.hidden = !created;
  if (created) {
    issue.href = "https://github.com/Ninot1Quyi/chatgpt-desktop-community/issues/" + result.number;
    issue.textContent = t("查看 Issue #", "View issue #") + result.number;
  } else {
    timer = setTimeout(checkStatus, 30000);
  }
}

async function checkStatus() {
  if (!id || refresh.disabled) return;
  const request = id;
  refresh.disabled = true;
  try {
    const result = await post("/status", { id });
    if (request === id) showReceipt(result);
  } catch (err) {
    if (request !== id) return;
    receipt.querySelector("p").textContent = err.message === "404"
      ? t("查询记录已过期，请在已有问题中查看。", "Receipt expired. Please browse existing issues.")
      : t("暂时无法获取状态，请稍后刷新。", "Status unavailable. Please refresh later.");
  } finally {
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", checkStatus);
document.querySelector("#another").addEventListener("click", () => {
  clearTimeout(timer);
  id = previous = null;
  try { sessionStorage.removeItem(receiptKey); } catch {}
  form.reset();
  form.hidden = false;
  receipt.hidden = true;
  form.elements.title.focus();
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (submit.disabled) return;
  error.hidden = true;
  const data = Object.fromEntries(new FormData(form));
  data.publish = form.elements.publish.checked;
  const draft = JSON.stringify([data, attachments.map(item => item.url)]);
  if (previous !== draft) id = crypto.randomUUID();
  previous = draft;
  submit.disabled = true;
  attach.disabled = true;
  submit.textContent = t("正在提交…", "Submitting…");
  try {
    let body = { id, ...data };
    if (attachments.length) {
      const payload = new FormData();
      payload.append("report", JSON.stringify(body));
      for (const { file } of attachments) payload.append("images", file, "screenshot");
      body = payload;
    }
    const result = await post("", body);
    try { sessionStorage.setItem(receiptKey, id); } catch {}
    for (const item of attachments) URL.revokeObjectURL(item.url);
    attachments.length = 0;
    fileError.hidden = true;
    showReceipt(result);
    receipt.querySelector("h2").focus();
  } catch (err) {
    const messages = {
      400: t("标题至少 4 个字符。请填写至少 10 个字符的描述，或添加截图。", "Use a title of 4 or more characters and add details or a screenshot."),
      415: t("图片格式有误，请重新选择 PNG、JPEG 或 WebP 图片。", "Choose a valid PNG, JPEG or WebP image."),
      429: t("提交过于频繁，请稍后再试。", "Too many reports. Please try again later."),
      413: t("内容过大，最多 3 张图片，每张不超过 5 MB。", "Use up to 3 images, 5 MB each."),
    };
    error.textContent = messages[err.message] || t("暂时无法确认提交结果。请保留此页，稍后重试。", "Could not confirm submission. Please retry from this page.");
    error.hidden = false;
  } finally {
    submit.textContent = t("提交问题", "Submit report");
    submit.disabled = false;
    renderImages();
  }
});

submit.disabled = false;
try { id = sessionStorage.getItem(receiptKey); } catch {}
if (id) {
  form.hidden = true;
  receipt.hidden = false;
  receipt.querySelector("h2").textContent = t("查询反馈进度", "Checking report status");
  checkStatus();
}
