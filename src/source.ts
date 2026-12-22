
import type { BreezeSelection, CheerioAPI } from "breeze-plugin-kit";
import {
  DOMAINS,
  FALLBACK_DOMAIN_ID,
  REGION_OPTIONS,
  STATE_OPTIONS,
  TYPE_OPTIONS,
  type CategoryFilters,
  type SourceCard,
  type SourceCategoryResult,
  type SourceChapter,
  type SourceChapterContent,
  type SourceChapterImage,
  type SourceDetail,
  type SourceDomain,
  type SourceHomeSection,
  type SourceOptions,
  type SourceSearchResult,
} from "./source-types";

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

const COVER_BASE = "https://static-tw.baozimh.com/cover/";
const MAX_INTERNAL_PAGES = 64;
const REQUEST_TIMEOUT_MS = 15000;
const PAGE_LIMIT = 36;

/** 沿用 AGM 参考实现 network.json 里的请求头。 */
const REQUEST_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Accept-Language": "zh-CN,zh;q=0.9",
};

const HOME_SECTION_IDS: Record<string, string> = {
  热门漫画: "home-hot",
  熱門漫畫: "home-hot",
  推荐国漫: "home-cn",
  推薦國漫: "home-cn",
  推荐韩漫: "home-kr",
  推薦韓漫: "home-kr",
  推荐日漫: "home-jp",
  推薦日漫: "home-jp",
  热血漫画: "home-action",
  熱血漫畫: "home-action",
  最新上架: "home-new",
  最近更新: "home-latest",
};

// ---------------------------------------------------------------------------
// types
// ---------------------------------------------------------------------------

type ChapterRef = {
  comicId: string;
  section: number;
  chapter: number;
};

type ChapterEntry = ChapterRef & {
  chapterId: string;
  title: string;
  number: number | null;
};

type ValidatedFilters = {
  type: string;
  region: string;
  state: string;
};

type DetailStats = {
  likes: number | null;
  views: number | null;
  favorites: number | null;
};

type ChapterPagePair = {
  domain: SourceDomain;
  baseUrl: string;
  detailHtml: string;
  firstPageHtml: string | null;
  chapterError: Error | null;
};

type FetchOutcome =
  | { ok: true; html: string }
  | { ok: false; error: unknown };

// ---------------------------------------------------------------------------
// general helpers
// ---------------------------------------------------------------------------

function clean(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function multilineText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const lines = String(value).replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    output.push(lines[i].replace(/[ \t\u00a0]+/g, " ").trim());
  }
  while (output.length > 0 && output[0] === "") output.shift();
  while (output.length > 0 && output[output.length - 1] === "") output.pop();
  const text = output.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text || null;
}

function uniqueStrings(values: unknown): string[] {
  const output: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(values)) return output;
  for (let i = 0; i < values.length; i += 1) {
    const text = clean(values[i]);
    if (!text) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    output.push(text);
  }
  return output;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeLabel(value: unknown): string {
  const target = clean(value);
  for (let i = 0; i < TYPE_OPTIONS.length; i += 1) {
    if (TYPE_OPTIONS[i].value === target) return TYPE_OPTIONS[i].label;
  }
  return "";
}

function hasOption(
  options: ReadonlyArray<{ label: string; value: string }>,
  value: unknown,
): boolean {
  const target = clean(value);
  for (let i = 0; i < options.length; i += 1) {
    if (options[i].value === target) return true;
  }
  return false;
}

function pageOf(value: unknown): number {
  if (value === null || value === undefined || value === "") return 1;
  const page = Number(value);
  if (!Number.isFinite(page) || page < 1 || Math.floor(page) !== page) {
    throw new Error("页码不正确");
  }
  return page;
}

function normalizeId(value: unknown, fieldName: string): string {
  const text = clean(value);
  if (!text) throw new Error(fieldName + " 不能为空");
  return text;
}

function toPositiveInt(value: unknown): number | null {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || Math.floor(number) !== number) {
    return null;
  }
  return number;
}

function languageFor(baseUrl: string): string {
  const text = String(baseUrl || "").toLowerCase();
  return /^https?:\/\/tw\./.test(text) ? "tw" : "cn";
}

function statusFromText(value: unknown): string {
  const text = clean(value).toLowerCase();
  if (!text) return "unknown";
  if (/连载|連載|ongoing|serial/.test(text)) return "ongoing";
  if (/完结|完結|completed|finished/.test(text)) return "completed";
  if (/休刊|暂停|暫停|hiatus/.test(text)) return "hiatus";
  return "unknown";
}

function parseDateText(value: unknown): string | null {
  const text = clean(value);
  if (!text) return null;
  let match = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (!match) {
    match = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  }
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  const monthText = (month < 10 ? "0" : "") + String(month);
  const dayText = (day < 10 ? "0" : "") + String(day);
  return String(year) + "-" + monthText + "-" + dayText + "T00:00:00+08:00";
}

function formatInfoDate(value: unknown): string {
  const text = clean(value);
  if (!text) return "";
  const dateOnly = text.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) return dateOnly[1];
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return "";
  if (match[2] === "00" && match[3] === "00") return match[1];
  return match[1] + " " + match[2] + ":" + match[3];
}

function formatInfoNumber(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return String(value);
}

function buildDetailInfoItems(
  stats: DetailStats | null,
  uploadedAt: string | null,
  updatedAt: string | null,
  pageCount: number | null,
  chapterCount: number,
): Array<{ name: string; value: string }> {
  const items: Array<{ name: string; value: string }> = [];
  if (stats) {
    const likes = formatInfoNumber(stats.likes);
    if (likes) items.push({ name: "喜欢", value: likes });
    const views = formatInfoNumber(stats.views);
    if (views) items.push({ name: "浏览", value: views });
    const favorites = formatInfoNumber(stats.favorites);
    if (favorites) items.push({ name: "收藏", value: favorites });
  }
  const uploadedText = formatInfoDate(uploadedAt);
  if (uploadedText) items.push({ name: "上传时间", value: uploadedText });
  const updatedText = formatInfoDate(updatedAt);
  if (updatedText) items.push({ name: "更新时间", value: updatedText });
  const pages = formatInfoNumber(pageCount);
  if (pages) items.push({ name: "页数", value: pages });
  const chapters = formatInfoNumber(chapterCount);
  if (chapters) items.push({ name: "章节数", value: chapters });
  return items;
}

function chapterNumber(title: unknown): number | null {
  const text = clean(title);
  const match = text.match(/^\s*第?\s*(\d+)\s*(?:话|話|回|章)?(?:\s|$|[：:])/);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number < 0 || Math.floor(number) !== number) {
    return null;
  }
  return number;
}

function safeDecode(value: unknown): string {
  try {
    return decodeURIComponent(String(value || "").replace(/\+/g, " "));
  } catch {
    return String(value || "");
  }
}

function parseQueryParams(href: unknown): Record<string, string> {
  let raw = String(href || "");
  const hash = raw.indexOf("#");
  if (hash >= 0) raw = raw.slice(0, hash);
  const question = raw.indexOf("?");
  if (question < 0) return {};
  const parts = raw.slice(question + 1).split("&");
  const result: Record<string, string> = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    const equal = part.indexOf("=");
    const key = equal >= 0 ? part.slice(0, equal) : part;
    const value = equal >= 0 ? part.slice(equal + 1) : "";
    result[safeDecode(key)] = safeDecode(value);
  }
  return result;
}

function parseChapterHref(href: unknown): ChapterRef | null {
  const text = String(href || "").replace(/&amp;/gi, "&");
  const pathMatch = text.match(/\/comic\/chapter\/([\w-]+)\/(\d+)_(\d+)\.html/);
  if (pathMatch) {
    return {
      comicId: pathMatch[1],
      section: Number(pathMatch[2]),
      chapter: Number(pathMatch[3]),
    };
  }
  const params = parseQueryParams(text);
  const comicId = String(params.comic_id || "").trim();
  const section = String(params.section_slot || "").trim();
  const chapter = String(params.chapter_slot || "").trim();
  if (!/^[\w-]+$/.test(comicId)) return null;
  if (!/^\d+$/.test(section) || !/^\d+$/.test(chapter)) return null;
  return {
    comicId,
    section: Number(section),
    chapter: Number(chapter),
  };
}

function chapterKeyOf(ref: ChapterRef): string {
  return ref.comicId + ":" + ref.section + ":" + ref.chapter;
}

function chapterPathOf(ref: ChapterRef): string {
  return String(ref.section) + "_" + String(ref.chapter);
}

/**
 * 解析 Breeze 章节标识：标准格式 "{section}_{chapter}"，同时兼容旧格式
 * "{comicId}:{section}:{chapter}"。
 */
function parseChapterRef(chapterId: unknown, comicId: string): ChapterRef | null {
  const text = clean(chapterId);
  const simple = text.match(/^(\d+)_(\d+)$/);
  if (simple) {
    return {
      comicId,
      section: Number(simple[1]),
      chapter: Number(simple[2]),
    };
  }
  const prefixed = text.match(/^([\w-]+):(\d+):(\d+)$/);
  if (prefixed) {
    return {
      comicId: prefixed[1],
      section: Number(prefixed[2]),
      chapter: Number(prefixed[3]),
    };
  }
  return null;
}

function absoluteUrl(baseUrl: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  let resolved: string;
  try {
    resolved = new URL(raw, baseUrl).toString();
  } catch {
    return null;
  }
  const text = resolved.trim();
  if (!/^https?:\/\//i.test(text)) return null;
  return text;
}

function htmlDoc(html: string): CheerioAPI {
  if (typeof html !== "string" || !html.trim()) {
    throw new Error("页面返回为空，请稍后重试");
  }
  return BreezeHtml.load(html);
}

/** 把选择器结果里的每个元素重新包装成单元素选择器，兼容 BreezeHtml 与 cheerio。 */
function wrapElements($: CheerioAPI, selection: BreezeSelection): BreezeSelection[] {
  return selection.toArray().map((node) => $(node));
}

function metaMap($: CheerioAPI): Record<string, string> {
  const result: Record<string, string> = {};
  const nodes = wrapElements($, $("meta"));
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    let key = node.attr("property") || node.attr("name") || "";
    key = String(key).trim().toLowerCase();
    const content = node.attr("content");
    if (!key || content === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(result, key)) {
      result[key] = content;
    }
  }
  return result;
}

function checkChallenge(html: string): void {
  if (/challenge_required|<title>\s*Just a moment|cf-chl-/i.test(String(html))) {
    throw new SourceRequestError("网站要求网页验证，请切换线路或在浏览器中确认网站能否打开", {
      retryable: true,
    });
  }
}

// ---------------------------------------------------------------------------
// network + domain fallback
// ---------------------------------------------------------------------------

class SourceRequestError extends Error {
  readonly retryable: boolean;
  readonly status: number | null;

  constructor(
    message: string,
    options: { retryable?: boolean; status?: number | null } = {},
  ) {
    super(message);
    this.name = "SourceRequestError";
    this.retryable = options.retryable === true;
    this.status = options.status ?? null;
  }
}

function httpError(
  status: number,
  fallback: string,
  notFoundMessage: string | null,
): SourceRequestError {
  if (status === 404) {
    return new SourceRequestError(notFoundMessage ?? fallback, {
      status,
      retryable: false,
    });
  }
  if (status === 403) {
    return new SourceRequestError("请求被站点拒绝，请稍后重试或切换线路", {
      status,
      retryable: true,
    });
  }
  if (status === 429) {
    return new SourceRequestError("请求过于频繁，请稍后重试或切换线路", {
      status,
      retryable: true,
    });
  }
  if (status >= 500) {
    return new SourceRequestError("包子漫画服务器暂时不可用，请稍后重试或切换线路", {
      status,
      retryable: true,
    });
  }
  return new SourceRequestError(fallback, { status, retryable: false });
}

function orderedDomains(domainId?: string): SourceDomain[] {
  const target = typeof domainId === "string" ? domainId.trim() : "";
  const preferred =
    target && target !== "auto"
      ? DOMAINS.find((domain) => domain.id === target)
      : undefined;
  if (!preferred) return DOMAINS.slice();
  return [preferred].concat(DOMAINS.filter((domain) => domain.id !== preferred.id));
}

function buildUrl(
  baseUrl: string,
  path: string,
  query: Record<string, string | number> | null,
): string {
  const base = baseUrl.replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : "/" + path;
  const url = new URL(base + suffix);
  if (query) {
    const keys = Object.keys(query);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      url.searchParams.set(key, String(query[key]));
    }
  }
  return url.toString();
}

async function request(
  baseUrl: string,
  path: string,
  query: Record<string, string | number> | null,
  fallback: string,
  notFoundMessage: string | null,
): Promise<Response> {
  const url = buildUrl(baseUrl, path, query);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new SourceRequestError(fallback, { retryable: true });
  }
  if (!response.ok) {
    throw httpError(response.status, fallback, notFoundMessage);
  }
  return response;
}

async function fetchHtmlOn(
  baseUrl: string,
  path: string,
  query: Record<string, string | number> | null,
  fallback: string,
  notFoundMessage: string | null,
): Promise<string> {
  const response = await request(baseUrl, path, query, fallback, notFoundMessage);
  let html: string;
  try {
    html = await response.text();
  } catch {
    throw new SourceRequestError("页面返回异常，请稍后重试或切换线路", {
      retryable: true,
    });
  }
  if (!html.trim()) {
    throw new SourceRequestError("页面返回为空，请稍后重试", { retryable: true });
  }
  checkChallenge(html);
  return html;
}

async function fetchJsonOn(
  baseUrl: string,
  path: string,
  query: Record<string, string | number> | null,
  fallback: string,
): Promise<unknown> {
  const response = await request(baseUrl, path, query, fallback, null);
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new SourceRequestError("接口返回异常，请稍后重试或切换线路", {
      retryable: true,
    });
  }
  if (data === null || data === undefined) {
    throw new SourceRequestError("接口返回为空，请稍后重试", { retryable: true });
  }
  return data;
}

async function withDomainFallback<T>(
  options: SourceOptions | undefined,
  action: (baseUrl: string, domain: SourceDomain) => Promise<T>,
): Promise<T> {
  const candidates = orderedDomains(options?.domainId);
  let lastError: Error | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const domain = candidates[i];
    try {
      return await action(domain.baseUrl, domain);
    } catch (error) {
      if (error instanceof SourceRequestError && error.retryable) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  throw lastError ?? new Error("请求失败，请检查网络或切换线路");
}

// ---------------------------------------------------------------------------
// card parsing
// ---------------------------------------------------------------------------

function findComicLink(
  $: CheerioAPI,
  element: BreezeSelection,
): { comicId: string; node: BreezeSelection } | null {
  const anchors = wrapElements($, element.find("a[href]"));
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    const href = anchor.attr("href");
    if (typeof href !== "string") continue;
    const match = href.match(/\/comic\/([\w-]+)(?:[?#/]|$)/);
    if (match) return { comicId: match[1], node: anchor };
  }
  return null;
}

function findCardImage($: CheerioAPI, element: BreezeSelection): string {
  let node = element.find("amp-img[src]").first();
  if (node.length === 0) node = element.find("amp-img[data-src]").first();
  if (node.length === 0) node = element.find("amp-img").first();
  if (node.length === 0) node = element.find("img").first();
  if (node.length === 0) return "";
  return node.attr("src") || node.attr("data-src") || "";
}

function parseHtmlCard(
  $: CheerioAPI,
  element: BreezeSelection,
  baseUrl: string,
): SourceCard | null {
  const link = findComicLink($, element);
  if (!link) return null;
  const titleNode = element.find("h3").first();
  let title = titleNode.length > 0 ? clean(titleNode.text()) : "";
  if (!title) title = clean(link.node.attr("title") || "");
  if (!title) return null;
  const cover = absoluteUrl(baseUrl, findCardImage($, element));
  const tags = uniqueStrings(
    wrapElements($, element.find("div.tabs > span")).map((node) => clean(node.text())),
  );
  const smallNode = element.find("small").first();
  const smallText = smallNode.length > 0 ? clean(smallNode.text()) : "";
  let authors: string[] = [];
  let latestChapter: string | null = null;
  if (smallText) {
    if (smallText.startsWith("更新")) {
      latestChapter = clean(smallText.replace(/^更新(?:至|到)\s*/, ""));
    } else {
      authors = [smallText];
    }
  }
  return {
    comicId: link.comicId,
    title,
    cover,
    authors,
    status: "unknown",
    latestChapter,
    tags,
    summary: null,
  };
}

function parseHtmlCards(
  $: CheerioAPI,
  cards: BreezeSelection,
  baseUrl: string,
): SourceCard[] {
  const nodes = wrapElements($, cards);
  const parsed: SourceCard[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const card = parseHtmlCard($, nodes[i], baseUrl);
    if (!card) continue;
    parsed.push(card);
  }
  return parsed;
}

function parseSearchTotal($: CheerioAPI): number | null {
  const nodes = wrapElements($, $(".text-body"));
  for (let i = 0; i < nodes.length; i += 1) {
    const text = clean(nodes[i].text());
    if (!/结果|結果/.test(text)) continue;
    const match = text.match(/[（(]\s*(\d+)\s*[）)]/);
    if (!match) continue;
    const total = Number(match[1]);
    if (Number.isFinite(total) && total >= 0) return total;
  }
  return null;
}

function categoryCard(item: unknown): SourceCard | null {
  if (!isRecord(item)) return null;
  const comicId = clean(item.comic_id);
  const title = clean(item.name);
  if (!comicId || !title) return null;
  let cover: string | null = null;
  const topicImage = clean(item.topic_img).replace(/^\/+/, "");
  if (topicImage) {
    cover = COVER_BASE + topicImage + "?w=285&h=375&q=100";
  }
  const rawAuthor: unknown = item.author;
  let authors: string[] = [];
  if (Array.isArray(rawAuthor)) {
    authors = uniqueStrings(rawAuthor);
  } else {
    const author = clean(rawAuthor);
    if (author) authors = [author];
  }
  const rawTypes: unknown = item.type_names;
  const tags = Array.isArray(rawTypes) ? uniqueStrings(rawTypes) : [];
  return {
    comicId,
    title,
    cover,
    authors,
    status: "unknown",
    latestChapter: null,
    tags,
    summary: null,
  };
}

function categoryQuery(
  baseUrl: string,
  type: string,
  region: string,
  state: string,
  page: number,
  limit: number,
): Record<string, string | number> {
  return {
    type,
    region,
    state,
    filter: "*",
    page,
    limit,
    language: languageFor(baseUrl),
    __amp_source_origin: baseUrl,
  };
}

function validateCategoryFilters(filters: unknown): ValidatedFilters {
  const raw: Record<string, unknown> = isRecord(filters) ? filters : {};
  const type = clean(raw.type || "all");
  const region = clean(raw.region || "all");
  const state = clean(raw.state || "all");
  if (!typeLabel(type)) throw new Error("类型筛选条件无效");
  if (!hasOption(REGION_OPTIONS, region)) throw new Error("地区筛选条件无效");
  if (!hasOption(STATE_OPTIONS, state)) throw new Error("状态筛选条件无效");
  return { type, region, state };
}

async function loadCategoryPageOn(
  baseUrl: string,
  filters: ValidatedFilters,
  page: number,
): Promise<SourceCategoryResult> {
  const data = await fetchJsonOn(
    baseUrl,
    "/api/bzmhq/amp_comic_list",
    categoryQuery(baseUrl, filters.type, filters.region, filters.state, page, PAGE_LIMIT),
    "分类接口请求失败，请检查网络或切换线路",
  );
  if (!isRecord(data) || !Array.isArray(data.items)) {
    throw new Error("分类接口没有返回漫画列表");
  }
  const items: unknown[] = data.items;
  const cards: SourceCard[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const card = categoryCard(items[i]);
    if (card) cards.push(card);
  }
  const next = data.next;
  const hasMore = next !== null && next !== undefined && String(next).trim() !== "";
  return { cards, hasMore };
}

// ---------------------------------------------------------------------------
// home
// ---------------------------------------------------------------------------

function homeSectionId(title: string, index: number): string {
  if (Object.prototype.hasOwnProperty.call(HOME_SECTION_IDS, title)) {
    return HOME_SECTION_IDS[title];
  }
  return "home-extra-" + String(index + 1);
}

function parseHomeSections(html: string, baseUrl: string): SourceHomeSection[] {
  const $ = htmlDoc(html);
  const parts = wrapElements($, $("div.index-recommend-items"));
  const sections: SourceHomeSection[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const titleNode = part.find(".catalog-title").first();
    const title = titleNode.length > 0 ? clean(titleNode.text()) : "";
    if (!title) continue;
    const cards = parseHtmlCards($, part.find("div.comics-card"), baseUrl);
    if (cards.length === 0) continue;
    sections.push({
      id: homeSectionId(title, i),
      title,
      cards,
    });
  }
  if (sections.length === 0) {
    throw new Error("未找到首页漫画列表，网站可能改变了首页结构");
  }
  return sections;
}

// ---------------------------------------------------------------------------
// detail
// ---------------------------------------------------------------------------

function collectChapterEntries($: CheerioAPI): ChapterEntry[] {
  // 详情页“最新章节”是同一章节列表的预览；“章节目录”的 #chapter-items 与
  // #chapters_other_list 是初始段和“查看全部”段，不是可独立归属的章节组。
  let anchors = wrapElements($, $("#chapter-items .comics-chapters > a"));
  const other = wrapElements($, $("#chapters_other_list .comics-chapters > a"));
  if (other.length > 0) anchors = anchors.concat(other);
  if (anchors.length === 0) {
    anchors = wrapElements($, $(".comics-chapters > a"));
  }
  const entries: ChapterEntry[] = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    const ref = parseChapterHref(anchor.attr("href"));
    if (!ref) continue;
    const span = anchor.find("span").first();
    let title = span.length > 0 ? clean(span.text()) : "";
    if (!title) title = clean(anchor.text());
    if (!title) continue;
    const key = chapterKeyOf(ref);
    if (Object.prototype.hasOwnProperty.call(seen, key)) continue;
    seen[key] = true;
    entries.push({
      chapterId: chapterPathOf(ref),
      comicId: ref.comicId,
      section: ref.section,
      chapter: ref.chapter,
      title,
      number: chapterNumber(title),
    });
  }
  entries.sort((left, right) => {
    if (left.section !== right.section) return left.section - right.section;
    return left.chapter - right.chapter;
  });
  if (entries.length === 0) {
    throw new Error("未找到可读取的章节，网站可能改变了章节页面结构");
  }
  return entries;
}

function parseRelated($: CheerioAPI, baseUrl: string, comicId: string): SourceCard[] {
  const items = wrapElements($, $("div.recommend--item"));
  const cards: SourceCard[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.find("div.tag-comic").first().length === 0) continue;
    const link = findComicLink($, item);
    if (!link || link.comicId === comicId) continue;
    const span = item.find("span").first();
    let title = span.length > 0 ? clean(span.text()) : "";
    if (!title) title = clean(link.node.attr("title") || "");
    if (!title) continue;
    if (seen.has(link.comicId)) continue;
    seen.add(link.comicId);
    cards.push({
      comicId: link.comicId,
      title,
      cover: absoluteUrl(baseUrl, findCardImage($, item)),
      authors: [],
      status: "unknown",
      latestChapter: null,
      tags: [],
      summary: null,
    });
  }
  return cards;
}

function parseDetailFromDoc($: CheerioAPI, comicId: string, baseUrl: string): SourceDetail {
  const metas = metaMap($);
  const titleNode = $("h1.comics-detail__title").first();
  let title = titleNode.length > 0 ? clean(titleNode.text()) : "";
  if (!title) title = clean(metas["og:novel:book_name"] || "");
  if (!title) {
    throw new Error("未找到漫画详情，漫画可能已下架或页面结构已改变");
  }

  const authorNode = $("div.comics-detail__author").first();
  let author = authorNode.length > 0 ? clean(authorNode.text()) : "";
  if (!author) author = clean(metas["og:novel:author"] || "");
  const authors = author ? [author] : [];

  let status = statusFromText(metas["og:novel:status"] || "");
  const tagValues: string[] = [];
  const tagNodes = wrapElements($, $("div.tag-list > span"));
  for (let i = 0; i < tagNodes.length; i += 1) {
    const text = clean(tagNodes[i].text());
    if (text) tagValues.push(text);
  }
  if (status === "unknown") {
    for (let i = 0; i < tagValues.length; i += 1) {
      const candidate = statusFromText(tagValues[i]);
      if (candidate !== "unknown") {
        status = candidate;
        break;
      }
    }
  }
  let tags = uniqueStrings(
    tagValues.filter((value) => statusFromText(value) === "unknown"),
  );
  // og:novel:category 可能是 "奇幻,古风,少年" 这样的整串多标签，
  // 不能再把它当成单个标签追加（否则会和 tag-list 里已有的标签重复）。
  const categoryRaw = clean(metas["og:novel:category"] || "");
  if (categoryRaw) {
    const categoryTags = categoryRaw
      .split(/[,，、/|]/)
      .map((item) => clean(item))
      .filter((item) => item && statusFromText(item) === "unknown");
    tags = uniqueStrings(tags.concat(categoryTags));
  }

  const descriptionNode = $("p.comics-detail__desc").first();
  const description =
    descriptionNode.length > 0 ? multilineText(descriptionNode.text()) : null;

  let coverRaw = clean(metas["og:image"] || "");
  if (!coverRaw) {
    let coverNode = $("div.l-content > div > div > amp-img").first();
    if (coverNode.length === 0) coverNode = $("amp-img[src]").first();
    if (coverNode.length === 0) coverNode = $("img[src]").first();
    if (coverNode.length > 0) {
      coverRaw = coverNode.attr("src") || coverNode.attr("data-src") || "";
    }
  }
  const cover = absoluteUrl(baseUrl, coverRaw);

  const updatedNode = $("div.supporting-text em").first();
  const updatedAt =
    updatedNode.length > 0 ? parseDateText(updatedNode.text()) : null;

  const entries = collectChapterEntries($);
  const chapters: SourceChapter[] = entries.map((entry) => ({
    chapterId: entry.chapterId,
    section: entry.section,
    chapter: entry.chapter,
    title: entry.title,
    number: entry.number,
    uploadedAt: null,
    pageCount: null,
  }));
  const related = parseRelated($, baseUrl, comicId);
  const stats: DetailStats = { likes: null, views: null, favorites: null };
  const uploadedAt: string | null = null;
  const pageCount: number | null = null;

  return {
    comicId,
    title,
    cover,
    authors,
    status,
    uploadedAt,
    updatedAt,
    pageCount,
    chapterCount: chapters.length,
    tags,
    description: description ?? "",
    chapters,
    related,
    infoItems: buildDetailInfoItems(
      stats,
      uploadedAt,
      updatedAt,
      pageCount,
      chapters.length,
    ),
  };
}

function parseDetail(html: string, comicId: string, baseUrl: string): SourceDetail {
  return parseDetailFromDoc(htmlDoc(html), comicId, baseUrl);
}

// ---------------------------------------------------------------------------
// chapter content
// ---------------------------------------------------------------------------

function parseChapterImages($: CheerioAPI, baseUrl: string): SourceChapterImage[] {
  const nodes = wrapElements($, $(".comic-contain .comic-contain__item"));
  const images: SourceChapterImage[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    let raw = node.attr("data-src");
    if (!raw) raw = node.attr("src");
    if (!raw) continue;
    const url = absoluteUrl(baseUrl, raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    images.push({
      url,
      width: toPositiveInt(node.attr("width")),
      height: toPositiveInt(node.attr("height")),
    });
  }
  return images;
}

function comicCoverSlug($: CheerioAPI, baseUrl: string): string {
  const metas = metaMap($);
  let raw = clean(metas["og:image"] || "");
  if (!raw) raw = clean(metas["twitter:image"] || "");
  const cover = absoluteUrl(baseUrl, raw);
  if (!cover) return "";
  const match = cover.match(/\/([^/?#]+)\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return match[1].toLowerCase();
  }
}

function imageComicSlug(url: string): string {
  const match = String(url || "").match(/\/scomic\/([^/?#]+)\//i);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return match[1].toLowerCase();
  }
}

function chapterImagesLookWrong(
  images: SourceChapterImage[],
  expectedCoverSlug: string,
): boolean {
  if (!Array.isArray(images) || images.length === 0) return true;
  if (!expectedCoverSlug) return false;
  let sawComicSlug = false;
  for (let i = 0; i < images.length; i += 1) {
    const slug = imageComicSlug(images[i].url);
    if (!slug) continue;
    sawComicSlug = true;
    if (slug === expectedCoverSlug) return false;
  }
  return sawComicSlug;
}

function chapterTitlePageCount($: CheerioAPI): number | null {
  const metas = metaMap($);
  let title = clean(metas["og:title"] || "");
  if (!title) {
    const titleNode = $("title").first();
    if (titleNode.length > 0) title = clean(titleNode.text());
  }
  const pattern = /\((\d+)\s*\/\s*(\d+)\)/g;
  let match: RegExpExecArray | null = null;
  let last: RegExpExecArray | null = null;
  while ((match = pattern.exec(title)) !== null) last = match;
  if (!last) return null;
  const total = Number(last[2]);
  if (!Number.isFinite(total) || total < 1 || Math.floor(total) !== total) {
    return null;
  }
  return total;
}

function nextPageNumber($: CheerioAPI): number | null {
  const anchors = wrapElements($, $("a[href]"));
  for (let i = 0; i < anchors.length; i += 1) {
    const text = clean(anchors[i].text());
    if (text.indexOf("下一页") < 0 && text.indexOf("下一頁") < 0) continue;
    const href = String(anchors[i].attr("href") || "").replace(/&amp;/gi, "&");
    const match = href.match(/\/comic\/chapter\/[^/?#]+\/\d+_\d+_(\d+)\.html/);
    if (!match) continue;
    const page = Number(match[1]);
    if (Number.isFinite(page) && page > 0 && Math.floor(page) === page) {
      return page;
    }
  }
  return null;
}

async function fetchChapterPageOn(
  baseUrl: string,
  ref: ChapterRef,
  page: number,
): Promise<string> {
  const chapterPath = chapterPathOf(ref);
  if (page === 1) {
    return fetchHtmlOn(
      baseUrl,
      "/comic/chapter/" + encodeURIComponent(ref.comicId) + "/" + chapterPath + ".html",
      null,
      "章节页面请求失败，请检查网络或切换线路",
      "章节不存在或已删除",
    );
  }
  return fetchHtmlOn(
    baseUrl,
    "/comic/chapter/" +
      encodeURIComponent(ref.comicId) +
      "/" +
      chapterPath +
      "_" +
      String(page) +
      ".html",
    null,
    "章节分页请求失败，请检查网络或切换线路",
    "章节内容分页不存在，请稍后重试或切换线路",
  );
}

async function collectChapterImages(
  ref: ChapterRef,
  firstPageHtml: string,
  detailDoc: CheerioAPI,
  detailBaseUrl: string,
  currentDomainId: SourceDomain["id"],
): Promise<{ images: SourceChapterImage[]; fallbackUsed: boolean }> {
  let activeBaseUrl = detailBaseUrl;
  let firstPageDoc = htmlDoc(firstPageHtml);
  let images = parseChapterImages(firstPageDoc, activeBaseUrl);
  const expectedCoverSlug =
    comicCoverSlug(detailDoc, detailBaseUrl) ||
    comicCoverSlug(firstPageDoc, activeBaseUrl);
  let fallbackUsed = false;

  if (chapterImagesLookWrong(images, expectedCoverSlug)) {
    if (currentDomainId === FALLBACK_DOMAIN_ID) {
      throw new Error("章节图片与当前漫画不一致，且没有可用备用线路");
    }
    const fallbackDomain = DOMAINS.find((domain) => domain.id === FALLBACK_DOMAIN_ID);
    if (!fallbackDomain) {
      throw new Error("章节图片与当前漫画不一致，且没有可用备用线路");
    }
    fallbackUsed = true;
    activeBaseUrl = fallbackDomain.baseUrl;
    const fallbackHtml = await fetchChapterPageOn(activeBaseUrl, ref, 1);
    firstPageDoc = htmlDoc(fallbackHtml);
    images = parseChapterImages(firstPageDoc, activeBaseUrl);
    if (chapterImagesLookWrong(images, expectedCoverSlug)) {
      throw new Error("备用线路也没有返回正确的章节图片，请稍后重试");
    }
  }

  if (images.length === 0) {
    throw new Error("章节没有返回图片，请检查线路或稍后重试");
  }

  const totalPages = chapterTitlePageCount(firstPageDoc);
  if (totalPages !== null && totalPages > 1) {
    if (totalPages > MAX_INTERNAL_PAGES) {
      throw new Error("章节分页过多，无法读取");
    }
    const requests: Array<Promise<string>> = [];
    for (let page = 2; page <= totalPages; page += 1) {
      requests.push(fetchChapterPageOn(activeBaseUrl, ref, page));
    }
    const pages = await Promise.all(requests);
    for (let i = 0; i < pages.length; i += 1) {
      const pageDoc = htmlDoc(pages[i]);
      const pageImages = parseChapterImages(pageDoc, activeBaseUrl);
      if (pageImages.length === 0) {
        throw new Error("章节分页没有返回图片，请稍后重试或切换线路");
      }
      images = images.concat(pageImages);
    }
  } else {
    let nextPage = nextPageNumber(firstPageDoc);
    const visited: Record<number, boolean> = {};
    while (nextPage !== null && nextPage > 0) {
      if (visited[nextPage]) {
        throw new Error("章节分页链接重复，无法继续读取");
      }
      if (nextPage > MAX_INTERNAL_PAGES) {
        throw new Error("章节分页过多，无法读取");
      }
      visited[nextPage] = true;
      const pageHtml = await fetchChapterPageOn(activeBaseUrl, ref, nextPage);
      const pageDoc = htmlDoc(pageHtml);
      const pageImages = parseChapterImages(pageDoc, activeBaseUrl);
      if (pageImages.length === 0) {
        throw new Error("章节分页没有返回图片，请稍后重试或切换线路");
      }
      images = images.concat(pageImages);
      nextPage = nextPageNumber(pageDoc);
    }
  }

  return { images, fallbackUsed };
}

async function fetchDetailAndChapterFirstPage(
  comicId: string,
  ref: ChapterRef,
  options: SourceOptions | undefined,
): Promise<ChapterPagePair> {
  const candidates = orderedDomains(options?.domainId);
  let lastError: Error | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const domain = candidates[i];
    // 详情页与章节第 1 页并发请求；两边都拿到结果后再判断线路是否需要回退。
    const outcomes = await Promise.all([
      fetchHtmlOn(
        domain.baseUrl,
        "/comic/" + encodeURIComponent(comicId),
        null,
        "漫画详情请求失败，请检查网络或切换线路",
        "漫画不存在或已下架",
      ).then<FetchOutcome, FetchOutcome>(
        (html) => ({ ok: true, html }),
        (error: unknown) => ({ ok: false, error }),
      ),
      fetchChapterPageOn(domain.baseUrl, ref, 1).then<FetchOutcome, FetchOutcome>(
        (html) => ({ ok: true, html }),
        (error: unknown) => ({ ok: false, error }),
      ),
    ]);
    const detailResult = outcomes[0];
    const chapterResult = outcomes[1];

    if (detailResult.ok) {
      if (chapterResult.ok) {
        return {
          domain,
          baseUrl: domain.baseUrl,
          detailHtml: detailResult.html,
          firstPageHtml: chapterResult.html,
          chapterError: null,
        };
      }
      if (chapterResult.error instanceof SourceRequestError) {
        if (chapterResult.error.retryable) {
          lastError = chapterResult.error;
          continue;
        }
        // 章节页 404 等不可重试错误：先返回详情页，由调用方校验章节是否属于
        // 该漫画；若确实属于该漫画，再抛出章节页错误。
        return {
          domain,
          baseUrl: domain.baseUrl,
          detailHtml: detailResult.html,
          firstPageHtml: null,
          chapterError: chapterResult.error,
        };
      }
      throw chapterResult.error;
    }

    if (detailResult.error instanceof SourceRequestError) {
      if (detailResult.error.retryable) {
        lastError = detailResult.error;
        continue;
      }
      throw detailResult.error;
    }
    throw detailResult.error;
  }
  throw lastError ?? new Error("漫画详情请求失败，请检查网络或切换线路");
}

// ---------------------------------------------------------------------------
// exported data source API
// ---------------------------------------------------------------------------

export async function loadHomeSections(
  options?: SourceOptions,
): Promise<SourceHomeSection[]> {
  return withDomainFallback(options, async (baseUrl) => {
    const html = await fetchHtmlOn(
      baseUrl,
      "/",
      null,
      "首页请求失败，请检查网络或切换线路",
      null,
    );
    return parseHomeSections(html, baseUrl);
  });
}

export async function loadCategoryPage(
  page: number,
  filters: CategoryFilters,
  options?: SourceOptions,
): Promise<SourceCategoryResult> {
  const currentPage = pageOf(page);
  const selected = validateCategoryFilters(filters);
  return withDomainFallback(options, (baseUrl) =>
    loadCategoryPageOn(baseUrl, selected, currentPage),
  );
}

export async function searchByKeyword(
  keyword: string,
  page: number,
  options?: SourceOptions,
): Promise<SourceSearchResult> {
  const currentPage = pageOf(page);
  if (currentPage > 1) {
    return { cards: [], total: null };
  }
  const query = clean(keyword);
  if (!query) throw new Error("请输入搜索关键词");
  return withDomainFallback(options, async (baseUrl) => {
    const html = await fetchHtmlOn(
      baseUrl,
      "/search",
      { q: query },
      "搜索页面请求失败，请检查网络或切换线路",
      null,
    );
    const $ = htmlDoc(html);
    return {
      cards: parseHtmlCards($, $("div.comics-card"), baseUrl),
      total: parseSearchTotal($),
    };
  });
}

export async function loadDetail(
  comicId: string,
  options?: SourceOptions,
): Promise<SourceDetail> {
  const id = normalizeId(comicId, "comicId");
  return withDomainFallback(options, async (baseUrl) => {
    const html = await fetchHtmlOn(
      baseUrl,
      "/comic/" + encodeURIComponent(id),
      null,
      "漫画详情请求失败，请检查网络或切换线路",
      "漫画不存在或已下架",
    );
    return parseDetail(html, id, baseUrl);
  });
}

export async function loadChapterContent(
  comicId: string,
  chapterId: string,
  options?: SourceOptions,
): Promise<SourceChapterContent> {
  const id = normalizeId(comicId, "comicId");
  const ref = parseChapterRef(chapterId, id);
  if (!ref) {
    throw new Error("章节编号格式不正确，请重新打开漫画详情");
  }

  const pair = await fetchDetailAndChapterFirstPage(id, ref, options);
  const detailDoc = htmlDoc(pair.detailHtml);
  const detail = parseDetailFromDoc(detailDoc, id, pair.baseUrl);
  if (ref.comicId !== id) {
    throw new Error("章节不存在或不属于该漫画");
  }
  const canonicalId = chapterPathOf(ref);
  let currentIndex = -1;
  for (let i = 0; i < detail.chapters.length; i += 1) {
    if (detail.chapters[i].chapterId === canonicalId) {
      currentIndex = i;
      break;
    }
  }
  if (currentIndex < 0) {
    throw new Error("章节不存在或不属于该漫画");
  }
  const current = detail.chapters[currentIndex];
  if (pair.firstPageHtml === null) {
    throw pair.chapterError ?? new Error("章节页面请求失败，请检查网络或切换线路");
  }

  const collected = await collectChapterImages(
    ref,
    pair.firstPageHtml,
    detailDoc,
    pair.baseUrl,
    pair.domain.id,
  );

  const pages: SourceChapterImage[] = [];
  const seenUrls = new Set<string>();
  for (let i = 0; i < collected.images.length; i += 1) {
    const image = collected.images[i];
    if (!image || !image.url || seenUrls.has(image.url)) continue;
    seenUrls.add(image.url);
    pages.push({ url: image.url, width: image.width, height: image.height });
  }
  if (pages.length === 0) {
    throw new Error("章节没有返回图片，请检查线路或稍后重试");
  }

  return {
    comicId: id,
    comicTitle: detail.title,
    chapters: detail.chapters,
    chapter: {
      chapterId: current.chapterId,
      section: current.section,
      chapter: current.chapter,
      title: current.title,
      number: current.number,
      uploadedAt: current.uploadedAt,
      pageCount: pages.length,
      images: pages,
    },
    fallbackUsed: collected.fallbackUsed,
  };
}

export async function checkDomain(domainId: string): Promise<boolean> {
  const id = clean(domainId);
  const domain = DOMAINS.find((item) => item.id === id);
  if (!domain) return false;
  try {
    const data = await fetchJsonOn(
      domain.baseUrl,
      "/api/bzmhq/amp_comic_list",
      categoryQuery(domain.baseUrl, "all", "all", "all", 1, 1),
      "线路健康检查失败",
    );
    if (!isRecord(data) || !Array.isArray(data.items)) return false;
    return true;
  } catch {
    return false;
  }
}
