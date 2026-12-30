/**
 * 浏览器端按需搜索运行时：复用宿主/浏览器共享的纯匹配与替换函数。
 */

export {
  compileSearchPattern,
  countMatchesInText,
  findMatchesInLine,
  makeMatchSnippet,
  parseSearchFilters,
  pathMatchesFilters,
  replaceAllInLine,
  replaceAllInText,
  replaceSingleInText,
  replacementForMatch,
  workspaceMatchesFilters,
} from '../../host/search-core.js'
