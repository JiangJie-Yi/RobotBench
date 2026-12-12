/** 首頁也會用到的常數；不要在這裡 import 任何大東西（標頭檔、編譯器） */
export const CLANG_VERSION = '22.0.0-git20695-13';
/** 第一次下載的大小（@yowasp/clang 的 totalSize），給提示用 */
export const CLANG_BYTES = 104_146_055;
export const CACHE_NAME = `robotbench-clang-${CLANG_VERSION}`;
/** 全部下載完才寫的記號；有它才算「已經下載過」 */
export const CACHE_DONE = '/__robotbench/clang-complete';
