/**
 * 包子漫画数据源层与 Breeze 插件适配层之间的共享类型/常量。
 *
 * 该文件不依赖任何运行时 API，可安全用于类型检查与离线测试。
 */

export type DomainId = "webmota" | "kukuc" | "dinnerku" | "auto";

export type SourceDomain = {
  id: Exclude<DomainId, "auto">;
  name: string;
  baseUrl: string;
};

/** 线路列表：第一个为默认线路，最后一个为章节图片异常时的备用线路。 */
export const DOMAINS: ReadonlyArray<SourceDomain> = [
  {
    id: "webmota",
    name: "https://cn.webmota.com",
    baseUrl: "https://cn.webmota.com",
  },
  {
    id: "kukuc",
    name: "https://cn.kukuc.co",
    baseUrl: "https://cn.kukuc.co",
  },
  {
    id: "dinnerku",
    name: "https://tw.dinnerku.com",
    baseUrl: "https://tw.dinnerku.com",
  },
];

export const FALLBACK_DOMAIN_ID: Exclude<DomainId, "auto"> = "dinnerku";

export type SourceOptions = {
  /** "auto" 或缺省时按 DOMAINS 顺序自动尝试；也可传具体线路 id。 */
  domainId?: string;
};

export const TYPE_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "全部", value: "all" },
  { label: "恋爱", value: "lianai" },
  { label: "纯爱", value: "chunai" },
  { label: "古风", value: "gufeng" },
  { label: "异能", value: "yineng" },
  { label: "悬疑", value: "xuanyi" },
  { label: "剧情", value: "juqing" },
  { label: "科幻", value: "kehuan" },
  { label: "奇幻", value: "qihuan" },
  { label: "玄幻", value: "xuanhuan" },
  { label: "穿越", value: "chuanyue" },
  { label: "冒险", value: "mouxian" },
  { label: "推理", value: "tuili" },
  { label: "武侠", value: "wuxia" },
  { label: "格斗", value: "gedou" },
  { label: "战争", value: "zhanzheng" },
  { label: "热血", value: "rexie" },
  { label: "搞笑", value: "gaoxiao" },
  { label: "大女主", value: "danuzhu" },
  { label: "都市", value: "dushi" },
  { label: "总裁", value: "zongcai" },
  { label: "后宫", value: "hougong" },
  { label: "日常", value: "richang" },
  { label: "韩漫", value: "hanman" },
  { label: "少年", value: "shaonian" },
  { label: "其它", value: "qita" },
];

export const REGION_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "全部", value: "all" },
  { label: "国漫", value: "cn" },
  { label: "日本", value: "jp" },
  { label: "韩国", value: "kr" },
  { label: "欧美", value: "en" },
];

export const STATE_OPTIONS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "全部", value: "all" },
  { label: "连载中", value: "serial" },
  { label: "已完结", value: "pub" },
];

export type CategoryFilters = {
  type: string;
  region: string;
  state: string;
};

export type SourceCard = {
  comicId: string;
  title: string;
  cover: string | null;
  authors: string[];
  /** "ongoing" | "completed" | "hiatus" | "unknown" */
  status: string;
  latestChapter: string | null;
  tags: string[];
  summary: string | null;
};

export type SourceChapter = {
  /** URL 安全的章节标识，格式为 "{section}_{chapter}"。 */
  chapterId: string;
  section: number;
  chapter: number;
  title: string;
  number: number | null;
  uploadedAt: string | null;
  pageCount: number | null;
};

export type SourceDetail = {
  comicId: string;
  title: string;
  cover: string | null;
  authors: string[];
  status: string;
  uploadedAt: string | null;
  updatedAt: string | null;
  pageCount: number | null;
  chapterCount: number;
  tags: string[];
  description: string;
  chapters: SourceChapter[];
  related: SourceCard[];
  infoItems: Array<{ name: string; value: string }>;
};

export type SourceChapterImage = {
  url: string;
  width: number | null;
  height: number | null;
};

export type SourceChapterContent = {
  comicId: string;
  comicTitle: string;
  chapters: SourceChapter[];
  chapter: SourceChapter & { images: SourceChapterImage[] };
  /** 是否因为简体线路章节图片异常而临时读取了备用线路。 */
  fallbackUsed: boolean;
};

export type SourceHomeSection = {
  id: string;
  title: string;
  cards: SourceCard[];
};

export type SourceCategoryResult = {
  cards: SourceCard[];
  hasMore: boolean;
};

export type SourceSearchResult = {
  cards: SourceCard[];
  total: number | null;
};
