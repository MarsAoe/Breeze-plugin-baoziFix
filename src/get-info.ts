import type { InfoContract } from "breeze-plugin-kit";
import { PLUGIN_ID, buildBrowseScene } from "./common";

/**
 * 宿主较新版本在 InfoContract 上新增了插件首页能力标记。
 * 这里做本地兼容声明，避免旧版 breeze-plugin-kit 类型缺少该字段。
 */
type PluginInfoContract = InfoContract & {
  haveHome?: boolean;
};

/**
 * 插件基本信息与功能入口。
 * manifest 生成脚本直接 import 该函数，需保持纯同步、无副作用。
 */
export function buildPluginInfo(): PluginInfoContract {
  return {
    name: "包子漫画Fix",
    uuid: PLUGIN_ID,
    iconUrl: "https://raw.githubusercontent.com/MarsAoe/Breeze-plugin-baoziFix/refs/heads/main/assets/baozimh.png",
    describe:
      "包子漫画修复版：部分漫画章节缺失",
    version: "0.1.4",
    "updateUrl": "https://api.github.com/repos/MarsAoe/Breeze-plugin-baoziFix/releases/latest",
    home: "https://cn.webmota.com/",
    npmName: "breeze-plugin-baozifix",
    haveHome: true,
    function: [
      {
        id: "home",
        title: "推荐",
        action: {
          type: "openPluginFunction",
          payload: {
            id: "home",
            title: "推荐",
            presentation: "page",
            source: PLUGIN_ID,
          },
        },
      },
      {
        id: "browse",
        title: "全部",
        action: {
          type: "openComicList",
          payload: {
            scene: buildBrowseScene(),
          },
        },
      },
    ],
  };
}

export function buildManifestInfo(): InfoContract {
  return buildPluginInfo();
}
