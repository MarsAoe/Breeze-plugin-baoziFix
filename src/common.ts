/**
 * 包子漫画数据源到 Breeze 插件契约的公共映射与常量。
 *
 * 该文件只做纯数据转换，不在模块顶层调用任何运行时 bridge，
 * 便于离线测试与类型检查。
 */

import type {
  ActionItem,
  ChapterPage,
  ChapterSummary,
  ComicInfoPageAction,
  ComicListScene,
  ComicListItem,
  ImageItem,
  MetadataListItem,
  StringMap,
} from "breeze-plugin-kit";
import type {
  CategoryFilters,
  SourceCard,
  SourceChapter,
  SourceChapterContent,
} from "./source-types";

export const PLUGIN_ID = "23339534-8404-464e-ba32-56031415c03e";

/**
 * 站点真实存在的默认封面，同时作为占位图 URL。
 * 宿主会校验 url 非空，这里不能用 404 地址。
 */
export const NOT_FOUND_IMAGE_URL =
  "https://static-tw.baozimh.com/cover/default_cover.png";

export const PLACEHOLDER_IMAGE_PATH = "placeholder/image-404.png";

/** 请求站点页面与图片时使用的 User-Agent。 */
export const SITE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const DEFAULT_IMAGE_EXTENSION = "jpg";
const IMAGE_EXTENSIONS: ReadonlyArray<string> = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
];

/** 去除查询串与 hash 后取 URL 的 path 部分，避免依赖运行时 URL 实现。 */
function urlPath(url: string): string {
  const withoutHash = url.split("#")[0] ?? "";
  return withoutHash.split("?")[0] ?? "";
}

/** 从图片 URL 中提取文件名；提取不到时回退到序号文件名。 */
function fileNameFromUrl(url: string, index: number): string {
  const path = urlPath(url).trim();
  const slash = path.lastIndexOf("/");
  const name = slash >= 0 ? path.slice(slash + 1) : path;
  return name || `${index + 1}.${DEFAULT_IMAGE_EXTENSION}`;
}

/** 从图片 URL 中推断扩展名，只接受常见图片格式。 */
function imageExtension(url: string, index: number): string {
  const fileName = fileNameFromUrl(url, index);
  const dot = fileName.lastIndexOf(".");
  if (dot < 0 || dot === fileName.length - 1) {
    return DEFAULT_IMAGE_EXTENSION;
  }
  const ext = fileName.slice(dot + 1).toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext) ? ext : DEFAULT_IMAGE_EXTENSION;
}

export function toStringMap(value: unknown): StringMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as StringMap;
}

/**
 * 详情页 chip / metadata 单条数据。
 * onTap 缺省为 null（不可点击），避免宿主对空动作做解析。
 */
export function createActionItem(
  name: unknown,
  onTap: ComicInfoPageAction | null = null,
  extern: StringMap = {},
): ActionItem {
  return {
    name: String(name ?? ""),
    onTap,
    extern,
  };
}

export function createImage(
  input: {
    id?: string;
    url?: string;
    name?: string;
    path?: string;
    extern?: StringMap;
  } = {},
): ImageItem {
  return {
    id: String(input.id ?? ""),
    url: String(input.url ?? "").trim() || NOT_FOUND_IMAGE_URL,
    name: String(input.name ?? ""),
    path: String(input.path ?? "").trim() || PLACEHOLDER_IMAGE_PATH,
    extern: input.extern ?? {},
  };
}

export function createMetadataActionList(
  type: string,
  name: string,
  values: unknown,
  mapItem?: (value: string) => ActionItem,
): MetadataListItem {
  const list = Array.isArray(values) ? values : values == null ? [] : [values];
  const normalized = list
    .map((item) => String(item ?? "").trim())
    .filter((item) => item.length > 0)
    .map((item) => (mapItem ? mapItem(item) : createActionItem(item)));

  return {
    type,
    name,
    value: normalized,
  };
}

export function createBasicMetadata(
  type: string,
  name: string,
  values: unknown,
): MetadataListItem {
  return createMetadataActionList(type, name, values);
}

/** 把数据源状态码翻译成详情页展示文案。 */
export function statusLabel(status: string): string {
  switch (status) {
    case "ongoing":
      return "连载中";
    case "completed":
      return "已完结";
    case "hiatus":
      return "休刊";
    case "unknown":
      return "未知";
    default: {
      const text = typeof status === "string" ? status.trim() : "";
      return text || "未知";
    }
  }
}

/** 把分类/搜索/推荐里出现的数据源卡片映射为 Breeze 漫画条目。 */
export function createComicItemFromCard(card: SourceCard): ComicListItem {
  const comicId = card.comicId;
  const authors = Array.isArray(card.authors) ? card.authors : [];
  const tags = Array.isArray(card.tags) ? card.tags : [];
  const latestChapter =
    typeof card.latestChapter === "string" ? card.latestChapter.trim() : "";

  return {
    source: PLUGIN_ID,
    id: comicId,
    title: card.title,
    subtitle: latestChapter
      ? `更新至 ${latestChapter}`
      : (authors[0] ?? ""),
    finished: card.status === "completed",
    likesCount: 0,
    viewsCount: 0,
    updatedAt: "",
    cover: createImage({
      id: comicId,
      url: card.cover ?? undefined,
      name: `${comicId}.jpg`,
      path: `comic/${comicId}/cover.jpg`,
      extern: {},
    }),
    metadata: [
      createBasicMetadata("author", "作者", authors),
      createBasicMetadata("tags", "标签", tags),
      createBasicMetadata("status", "状态", [statusLabel(card.status)]),
    ],
    raw: {
      ...card,
      authors: [...authors],
      tags: [...tags],
    },
    extern: {},
  };
}

/**
 * 章节映射：四个章节 id 统一使用数据源的 `{section}_{chapter}` 章节标识，
 * 该格式可安全作为本地下载目录名；不设置 groupTitle（站点无分组）。
 */
export function mapSourceChapter(
  chapter: SourceChapter,
  order: number,
): ChapterSummary {
  const chapterId = String(chapter.chapterId ?? "").trim();
  return {
    id: chapterId,
    requestId: chapterId,
    logicalKey: chapterId,
    storageChapterId: chapterId,
    name: chapter.title,
    order,
    extern: {
      section: chapter.section,
      chapter: chapter.chapter,
    },
  };
}

/**
 * 章节导航列表：order 从 1 递增，id 为章节标识。
 * 按交付检查清单的要求保留完整统一章节字段（getReadSnapshot 与 getChapter 共用）。
 */
export function mapChapterNavigation(
  chapters: SourceChapter[],
): ChapterSummary[] {
  return chapters.map((chapter, index) => mapSourceChapter(chapter, index + 1));
}

/** 把当前章节的图片列表映射为阅读/下载用的 ChapterPage[]。 */
export function mapChapterPages(
  comicId: string,
  content: SourceChapterContent,
): ChapterPage[] {
  const chapterId = String(content.chapter.chapterId ?? "").trim();
  const images = Array.isArray(content.chapter.images)
    ? content.chapter.images
    : [];

  return images.map((image, index) => {
    const url = typeof image.url === "string" ? image.url.trim() : "";
    return {
      id: `p-${index + 1}`,
      name: fileNameFromUrl(url, index),
      path: `comic/${comicId}/${chapterId}/${index + 1}.${imageExtension(url, index)}`,
      url: url || NOT_FOUND_IMAGE_URL,
      extern: {
        width: image.width,
        height: image.height,
      },
    };
  });
}

/** 发现页默认列表场景（分类浏览）。getInfo 与 getComicListSceneBundle 共用。 */
export function buildBrowseScene(): ComicListScene {
  return buildBrowseSceneWithFilters("分类浏览");
}

/** 带默认筛选项的分类列表场景（功能页分类 / 首页分区入口使用）。 */
export function buildFilteredBrowseScene(
  title: string,
  filters: CategoryFilters,
): ComicListScene {
  return buildBrowseSceneWithFilters(title, filters);
}

function buildBrowseSceneWithFilters(
  title: string,
  filters?: CategoryFilters,
): ComicListScene {
  const extern: StringMap = { source: "browse" };
  if (filters) {
    extern.type = filters.type;
    extern.region = filters.region;
    extern.state = filters.state;
  }

  return {
    title,
    source: PLUGIN_ID,
    body: {
      type: "pluginPagedComicList",
      request: {
        fnPath: "getRankingData",
        core: {},
        extern,
      },
    },
    filter: {
      fnPath: "getRankingFilterBundle",
      core: {},
      extern: { source: "browse" },
    },
  };
}
