import type {
  AdvancedSearchContract,
  CapabilitiesBundleContract,
  ChapterContent,
  ChapterContentContract,
  ChapterPayload,
  ChapterWithPages,
  ComicDetailContract,
  ComicDetailNormal,
  ComicDetailPayload,
  ComicListSceneBundleContract,
  ComicListScene,
  ComicPagedListContract,
  FetchImageBytesPayload,
  FilterBundleContract,
  FilterOption,
  FunctionPageComicSectionItem,
  FunctionPageContract,
  FunctionPageData,
  GetFunctionPagePayload,
  InfoContract,
  PagingInfo,
  ReadSnapshotContract,
  ReadSnapshotPayload,
  SearchComicPayload,
  SearchResultContract,
  SettingChangedPayload,
  SettingsBundleContract,
} from "breeze-plugin-kit";
import { flutterTools, pluginConfig, runtime } from "breeze-plugin-kit";
import {
  PLUGIN_ID,
  SITE_USER_AGENT,
  buildBrowseScene,
  buildFilteredBrowseScene,
  createActionItem,
  createComicItemFromCard,
  createImage,
  createMetadataActionList,
  mapChapterNavigation,
  mapChapterPages,
  mapSourceChapter,
  statusLabel,
  toStringMap,
} from "./common";
import { buildPluginInfo } from "./get-info";
import {
  checkDomain,
  loadCategoryPage,
  loadChapterContent,
  loadDetail,
  loadHomeSections,
  searchByKeyword,
} from "./source";
import {
  DOMAINS,
  REGION_OPTIONS,
  STATE_OPTIONS,
  TYPE_OPTIONS,
  type CategoryFilters,
  type SourceChapterContent,
  type SourceOptions,
} from "./source-types";

// ---------------------------------------------------------------------------
// 常量与配置
// ---------------------------------------------------------------------------

const DOMAIN_SETTING_KEY = "network.domain";
const AUTO_DOMAIN_ID = "auto";
const DEFAULT_TIMEOUT_MS = 30000;
const DOWNLOAD_CONCURRENCY = 4;

const VALID_DOMAIN_IDS: ReadonlySet<string> = new Set([
  AUTO_DOMAIN_ID,
  ...DOMAINS.map((domain) => domain.id),
]);

/**
 * 插件首页 tab 的本地类型（对齐新版宿主协议）。
 * 旧版 breeze-plugin-kit 未导出这些类型，这里只按宿主显示协议声明，
 * 不升级底层 API 依赖。
 */
type HomePageTab = {
  id: string;
  title: string;
  page: FunctionPageContract;
};

type HomeSceneTab = {
  id: string;
  title: string;
  scene: ComicListScene;
};

type HomeTab = HomePageTab | HomeSceneTab;

type HomePagesBundle = {
  source: string;
  scheme: {
    version: "1.0.0";
    type: "homePagesBundle";
  };
  data: {
    tabs: HomeTab[];
  };
};

// ---------------------------------------------------------------------------
// 通用辅助
// ---------------------------------------------------------------------------

/** 把入参规范化为 >=1 的整数；无效值回退到 fallback。 */
function toPositiveInt(value: unknown, fallback = 1): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const int = Math.trunc(num);
  return int >= 1 ? int : fallback;
}

/** 解开 pluginConfig 的 { ok, value } 信封，并兼容历史上多包一层 { value } 的情况。 */
function unwrapConfigValue(parsed: unknown): unknown {
  let current = parsed;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!current || typeof current !== "object" || Array.isArray(current)) break;
    const record = current as Record<string, unknown>;
    if (record.ok === false) return undefined;
    if (!Object.prototype.hasOwnProperty.call(record, "value")) break;
    current = record.value;
  }
  return current;
}

function normalizeDomainId(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return VALID_DOMAIN_IDS.has(text) ? text : AUTO_DOMAIN_ID;
}

/**
 * 读取线路配置。每次调用都重新读取，不使用模块级缓存；
 * 配置读取或解析失败时回退到 auto。
 */
async function getPreferredDomainId(): Promise<string> {
  try {
    const raw = await pluginConfig.load(DOMAIN_SETTING_KEY, AUTO_DOMAIN_ID);
    if (typeof raw !== "string" || !raw.trim()) return AUTO_DOMAIN_ID;
    const parsed: unknown = JSON.parse(raw);
    return normalizeDomainId(unwrapConfigValue(parsed));
  } catch {
    return AUTO_DOMAIN_ID;
  }
}

/** 每次调用数据源函数前现取线路配置。 */
async function getOptions(): Promise<SourceOptions> {
  return { domainId: await getPreferredDomainId() };
}

/** 读取分类筛选条件；优先 extern，兼容被平铺到顶层的字段。 */
function readCategoryFilters(payload: SearchComicPayload): CategoryFilters {
  const extern = toStringMap(payload.extern);
  const top = payload as Record<string, unknown>;
  const pick = (key: "type" | "region" | "state"): string => {
    const raw = extern[key] ?? top[key];
    const value = raw == null ? "" : String(raw).trim();
    return value || "all";
  };
  return {
    type: pick("type"),
    region: pick("region"),
    state: pick("state"),
  };
}

/** 首页分区标题到默认筛选条件的映射（同时兼容繁体线路的标题）。 */
function filtersForHomeSectionTitle(title: string): CategoryFilters {
  if (title.includes("国漫") || title.includes("國漫")) {
    return { type: "all", region: "cn", state: "all" };
  }
  if (title.includes("韩漫") || title.includes("韓漫")) {
    return { type: "all", region: "kr", state: "all" };
  }
  if (title.includes("日漫")) {
    return { type: "all", region: "jp", state: "all" };
  }
  if (title.includes("热血") || title.includes("熱血")) {
    return { type: "rexie", region: "all", state: "all" };
  }
  return { type: "all", region: "all", state: "all" };
}

function buildFilterOptions(
  options: ReadonlyArray<{ label: string; value: string }>,
  key: "type" | "region" | "state",
): FilterOption[] {
  return options.map((option) => ({
    label: option.label,
    value: option.value,
    result: { extern: { [key]: option.value } },
  }));
}

function buildFunctionPageScheme(): FunctionPageContract["scheme"] {
  return {
    version: "1.0.0",
    type: "page",
    title: "包子漫画",
    body: {
      type: "list",
      children: [{ type: "comic-section-list", key: "sections" }],
    },
  };
}

/**
 * 当前宿主的 FunctionPageData 约定：data[key] 直接是数组。
 * body 使用 comic-section-list / key = "sections" 时，data.sections 就是分区数组；
 * 官方 JmComic / ManHuaGui 插件均采用这一写法（旧文档写的 { sections: [...] } 已过时）。
 */
function createFunctionPageData(sections: FunctionPageComicSectionItem[]): FunctionPageData {
  return {
    sections,
    hasReachedMax: true,
  };
}

/** 校验 comicId / chapterId 并读取章节内容。 */
async function loadChapterData(
  payload: ChapterPayload | ReadSnapshotPayload,
): Promise<{ comicId: string; content: SourceChapterContent }> {
  const comicId = String(payload.comicId ?? "").trim();
  if (!comicId) throw new Error("comicId 不能为空");
  const chapterId = String(payload.chapterId ?? "").trim();
  if (!chapterId) throw new Error("chapterId 不能为空");
  const content = await loadChapterContent(
    comicId,
    chapterId,
    await getOptions(),
  );
  return { comicId, content };
}

/** 构建 getReadSnapshot / getChapter 共用的漫画、当前章节与章节导航数据。 */
function buildChapterContent(
  comicId: string,
  content: SourceChapterContent,
): ChapterContent {
  const currentChapter = content.chapter;
  const chapterIndex = content.chapters.findIndex(
    (chapter) => chapter.chapterId === currentChapter.chapterId,
  );
  const chapterOrder = chapterIndex >= 0 ? chapterIndex + 1 : 1;

  const chapter: ChapterWithPages = {
    ...mapSourceChapter(currentChapter, chapterOrder),
    pages: mapChapterPages(comicId, content),
  };

  return {
    comic: {
      id: comicId,
      source: PLUGIN_ID,
      title: content.comicTitle,
      extern: { comicId },
    },
    chapter,
    chapters: mapChapterNavigation(content.chapters),
  };
}

function isTimeoutOrAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { name?: unknown; message?: unknown };
  const name = typeof record.name === "string" ? record.name : "";
  const message = typeof record.message === "string" ? record.message : "";
  return (
    name === "TimeoutError" ||
    name === "AbortError" ||
    /timeout|timed out|abort/i.test(message)
  );
}

// ---------------------------------------------------------------------------
// 生命周期与信息
// ---------------------------------------------------------------------------

async function init(): Promise<{ source: string; data: { ok: boolean } }> {
  return { source: PLUGIN_ID, data: { ok: true } };
}

async function getInfo(): Promise<InfoContract> {
  return buildPluginInfo();
}

// ---------------------------------------------------------------------------
// 核心 API
// ---------------------------------------------------------------------------

async function searchComic(
  payload: SearchComicPayload = {},
): Promise<SearchResultContract> {
  const keyword = String(payload.keyword ?? "").trim();
  if (!keyword) throw new Error("请输入搜索关键词");

  const page = toPositiveInt(payload.page, 1);
  const result = await searchByKeyword(keyword, page, await getOptions());
  const items = result.cards.map(createComicItemFromCard);
  const total = result.total ?? items.length;
  const paging: PagingInfo = {
    page,
    pages: 1,
    total,
    hasReachedMax: true,
  };

  return {
    source: PLUGIN_ID,
    extern: payload.extern ?? null,
    scheme: {
      version: "1.0.0",
      type: "searchResult",
      source: PLUGIN_ID,
      list: "comicGrid",
    },
    data: { paging, items },
    paging,
    items,
  };
}

async function getComicDetail(
  payload: ComicDetailPayload = {},
): Promise<ComicDetailContract> {
  const comicId = String(payload.comicId ?? "").trim();
  if (!comicId) throw new Error("comicId 不能为空");

  const detail = await loadDetail(comicId, await getOptions());
  const eps = detail.chapters.map((chapter, index) =>
    mapSourceChapter(chapter, index + 1),
  );
  const recommend = detail.related.map(createComicItemFromCard);

  const normal: ComicDetailNormal = {
    comicInfo: {
      id: comicId,
      title: detail.title,
      titleMeta: [
        createActionItem(`状态：${statusLabel(detail.status)}`),
        ...detail.infoItems.map((item) =>
          createActionItem(`${item.name}：${item.value}`),
        ),
      ],
      creator: {
        // 作者统一放在下方“资讯”的 metadata 里展示；
        // 这里保持 name 与 avatar.url 全空，让宿主隐藏开始阅读按钮下的作者卡片。
        id: "",
        name: "",
        avatar: { id: "", url: "", name: "", path: "", extern: {} },
        onTap: null,
        extern: {},
      },
      description: detail.description,
      cover: createImage({
        id: comicId,
        url: detail.cover ?? undefined,
        name: `${comicId}.jpg`,
        path: `comic/${comicId}/cover.jpg`,
        extern: {},
      }),
      // 作者放在“资讯”区展示；连载状态在 titleMeta 展示，这里不再重复状态。
      metadata: [
        ...(detail.authors.length > 0
          ? [createMetadataActionList("author", "作者", detail.authors)]
          : []),
        ...(detail.tags.length > 0
          ? [createMetadataActionList("tags", "标签", detail.tags)]
          : []),
      ],
      extern: {},
    },
    eps,
    recommend,
    totalViews: 0,
    totalLikes: 0,
    totalComments: 0,
    isFavourite: false,
    isLiked: false,
    allowComments: false,
    allowCommentsReason: "包子漫画暂不支持评论",
    allowLike: false,
    allowLikeReason: "包子漫画暂不支持点赞",
    allowCollected: false,
    allowCollectedReason: "包子漫画暂不支持云端收藏",
    allowDownload: true,
    extern: {},
  };

  return {
    source: PLUGIN_ID,
    comicId,
    extern: payload.extern ?? null,
    scheme: {
      version: "1.0.0",
      type: "comicDetail",
      source: PLUGIN_ID,
    },
    data: {
      normal,
      raw: {
        comicInfo: {
          comicId: detail.comicId,
          title: detail.title,
          cover: detail.cover,
          authors: detail.authors,
          status: detail.status,
          uploadedAt: detail.uploadedAt,
          updatedAt: detail.updatedAt,
          pageCount: detail.pageCount,
          chapterCount: detail.chapterCount,
          tags: detail.tags,
          description: detail.description,
          infoItems: detail.infoItems,
          related: detail.related,
        },
        series: detail.chapters,
      },
    },
  };
}

async function getChapter(
  payload: ChapterPayload = {},
): Promise<ChapterContentContract> {
  const { comicId, content } = await loadChapterData(payload);

  return {
    source: PLUGIN_ID,
    comicId,
    chapterId: content.chapter.chapterId,
    extern: payload.extern ?? null,
    scheme: {
      version: "1.0.0",
      type: "chapterContent",
      source: PLUGIN_ID,
    },
    data: buildChapterContent(comicId, content),
  };
}

async function getReadSnapshot(
  payload: ReadSnapshotPayload = {},
): Promise<ReadSnapshotContract> {
  const { comicId, content } = await loadChapterData(payload);

  return {
    source: PLUGIN_ID,
    extern: payload.extern ?? null,
    data: buildChapterContent(comicId, content),
  };
}

async function fetchImageBytes(
  {
    url = "",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    taskGroupKey = "",
  }: FetchImageBytesPayload = {},
): Promise<Uint8Array<ArrayBufferLike>> {
  const targetUrl = String(url).trim();
  if (!targetUrl) throw new Error("url 不能为空");

  if (taskGroupKey && (await runtime.isTaskGroupCancelled(taskGroupKey))) {
    return new Uint8Array(new ArrayBuffer(0));
  }

  const timeout =
    typeof timeoutMs === "number" &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
      ? timeoutMs
      : DEFAULT_TIMEOUT_MS;

  let res: Response;
  try {
    res = await fetch(targetUrl, {
      headers: {
        "User-Agent": SITE_USER_AGENT,
        "x-rquickjs-host-offload-binary-v1": "1",
      },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    if (isTimeoutOrAbortError(error)) {
      throw new Error("图片下载超时，请稍后重试");
    }
    throw new Error("图片下载失败，请稍后重试");
  }

  if (!res.ok) {
    throw new Error(`下载失败: ${res.status} ${res.statusText}`);
  }

  try {
    return new Uint8Array(await res.arrayBuffer());
  } catch (error) {
    if (isTimeoutOrAbortError(error)) {
      throw new Error("图片下载超时，请稍后重试");
    }
    throw new Error("图片下载失败，请稍后重试");
  }
}

async function getDownloadConcurrency(): Promise<{ concurrency: number }> {
  return { concurrency: DOWNLOAD_CONCURRENCY };
}

// ---------------------------------------------------------------------------
// 发现与列表
// ---------------------------------------------------------------------------

async function getAdvancedSearchScheme(
  _payload: Record<string, unknown> = {},
): Promise<AdvancedSearchContract> {
  void _payload;
  // 站点搜索接口不支持分类/排序筛选，分类筛选由 getRankingFilterBundle 提供，
  // 这里返回空方案，避免宿主点击高级搜索时找不到函数。
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "advancedSearch",
      title: "高级搜索",
      fields: [],
    },
    data: { values: {} },
  };
}

async function getComicListSceneBundle(): Promise<ComicListSceneBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "comicListSceneBundle",
    },
    data: {
      scene: buildBrowseScene(),
    },
  };
}

async function getRankingData(
  payload: SearchComicPayload = {},
): Promise<ComicPagedListContract> {
  const page = toPositiveInt(payload.page, 1);
  const filters = readCategoryFilters(payload);
  const result = await loadCategoryPage(page, filters, await getOptions());
  const items = result.cards.map(createComicItemFromCard);

  return {
    source: PLUGIN_ID,
    extern: payload.extern ?? null,
    scheme: {
      version: "1.0.0",
      type: "rankingFeed",
      source: PLUGIN_ID,
    },
    data: {
      items,
      hasReachedMax: !result.hasMore,
    },
  };
}

async function getRankingFilterBundle(): Promise<FilterBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "rankingFilter",
      title: "筛选漫画",
      fields: [
        {
          key: "type",
          kind: "choice",
          label: "类型",
          options: buildFilterOptions(TYPE_OPTIONS, "type"),
        },
        {
          key: "region",
          kind: "choice",
          label: "地区",
          options: buildFilterOptions(REGION_OPTIONS, "region"),
        },
        {
          key: "state",
          kind: "choice",
          label: "状态",
          options: buildFilterOptions(STATE_OPTIONS, "state"),
        },
      ],
    },
    data: {
      values: {
        type: "all",
        region: "all",
        state: "all",
      },
    },
  };
}

async function getFunctionPage(
  payload: GetFunctionPagePayload = {},
): Promise<FunctionPageContract> {
  const id = String(payload.id ?? payload.extern?.id ?? "").trim();
  if (id !== "home") throw new Error(`未知功能: ${id}`);

  const scheme = buildFunctionPageScheme();
  const page = toPositiveInt(payload.page, 1);

  if (page > 1) {
    // 首页推荐只有第 1 页数据。
    return {
      source: PLUGIN_ID,
      scheme,
      data: createFunctionPageData([]),
    };
  }

  const homeSections = await loadHomeSections(await getOptions());

  const sections: FunctionPageComicSectionItem[] = homeSections.map(
    (section) => ({
      title: section.title,
      subtitle: "",
      action: {
        type: "openComicList",
        payload: {
          scene: buildFilteredBrowseScene(
            section.title,
            filtersForHomeSectionTitle(section.title),
          ),
        },
      },
      items: section.cards.map(createComicItemFromCard),
    }),
  );

  return {
    source: PLUGIN_ID,
    scheme,
    data: createFunctionPageData(sections),
  };
}

/**
 * 插件首页（宿主第一页）分页 tab。
 * 新版宿主通过 getInfo.haveHome 识别插件首页，并在打开时调用本函数；
 * 返回的 tab 可以是 page（FunctionPageContract）或 scene（ComicListScene）。
 */
async function getPluginHomePagesBundle(
  _payload: Record<string, unknown> = {},
): Promise<HomePagesBundle> {
  void _payload;
  const recommendPage = await getFunctionPage({ id: "home", page: 1 });
  const tabs: HomeTab[] = [
    { id: "home", title: "推荐", page: recommendPage },
    { id: "browse", title: "分类浏览", scene: buildBrowseScene() },
  ];
  return {
    source: PLUGIN_ID,
    scheme: { version: "1.0.0", type: "homePagesBundle" },
    data: { tabs },
  };
}

// ---------------------------------------------------------------------------
// 设置与能力
// ---------------------------------------------------------------------------

async function getSettingsBundle(): Promise<SettingsBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "settings",
      sections: [
        {
          id: "network",
          title: "线路",
          fields: [
            {
              key: DOMAIN_SETTING_KEY,
              kind: "choice",
              label: "访问线路",
              fnPath: "onDomainChanged",
              persist: true,
              options: [
                { label: "自动选择", value: AUTO_DOMAIN_ID },
                ...DOMAINS.map((domain) => ({
                  label: domain.name,
                  value: domain.id,
                })),
              ],
            },
          ],
        },
      ],
    },
    data: {
      canShowUserInfo: false,
      values: {
        [DOMAIN_SETTING_KEY]: await getPreferredDomainId(),
      },
    },
  };
}

async function onDomainChanged(
  payload: SettingChangedPayload<unknown> = {
    extern: {},
    key: DOMAIN_SETTING_KEY,
    value: AUTO_DOMAIN_ID,
  },
): Promise<Record<string, unknown>> {
  const value = normalizeDomainId(payload.value);
  await pluginConfig.save(
    DOMAIN_SETTING_KEY,
    JSON.stringify({ value }),
  );
  console.log("[onDomainChanged] 线路已切换:", value);
  return {};
}

async function getCapabilitiesBundle(): Promise<CapabilitiesBundleContract> {
  return {
    source: PLUGIN_ID,
    scheme: {
      version: "1.0.0",
      type: "capabilities",
      actions: [
        {
          key: "checkDomain",
          title: "测试当前线路",
          fnPath: "checkCurrentDomain",
        },
      ],
    },
    data: {},
  };
}

async function checkCurrentDomain(): Promise<{
  ok: boolean;
  domainId: string;
  testedDomainId: string;
}> {
  const domainId = await getPreferredDomainId();
  let testedDomainId = domainId;
  let ok = false;

  if (domainId === AUTO_DOMAIN_ID) {
    // 自动模式下按实际回退顺序逐条测试，任一条线路可用即视为当前线路可用。
    for (let i = 0; i < DOMAINS.length; i += 1) {
      testedDomainId = DOMAINS[i].id;
      if (await checkDomain(testedDomainId)) {
        ok = true;
        break;
      }
    }
  } else {
    ok = await checkDomain(domainId);
  }

  try {
    await flutterTools.showToast({
      message: ok ? "线路可用" : "线路不可用，请尝试切换线路",
      level: ok ? "success" : "error",
      seconds: 2,
    });
  } catch {
    // 宿主没有 Toast 能力时忽略提示失败。
  }

  return { ok, domainId, testedDomainId };
}

// ---------------------------------------------------------------------------
// default export — 导出所有宿主可调用的 fnPath
// ---------------------------------------------------------------------------

export default {
  init,
  getInfo,
  searchComic,
  getComicDetail,
  getReadSnapshot,
  getChapter,
  fetchImageBytes,
  getDownloadConcurrency,
  getComicListSceneBundle,
  getPluginHomePagesBundle,
  getRankingData,
  getRankingFilterBundle,
  getAdvancedSearchScheme,
  getFunctionPage,
  getSettingsBundle,
  getCapabilitiesBundle,
  onDomainChanged,
  checkCurrentDomain,
};
