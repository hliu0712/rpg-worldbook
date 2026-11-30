// Guidance for the calling model, never an approval or an automatic rewrite.
// Unknown reasons require a decision rather than being treated as formatting.
export function saveRecovery(reasons: string[], issues: Array<{ code: string; path: string; message: string }> = []) {
  const repairs = reasons.map((reason) => {
    let action = "保留原剧情和失败原因，核对既有设定；涉及冲突、删除、知情范围或不确定事实时请用户决定。";
    let repairable = false;
    if (/原文摘录|新场景未在|新增线索缺少|状态值缺少|新别名缺少/.test(reason)) {
      action = "核对真实对话原文，直接摘录对应字段；不能改写 raw_text 来迁就草稿，也不能补造证据。原文仍不支持时请用户核对。";
      repairable = true;
    } else if (/同批多项指向同一实体/.test(reason)) {
      action = "合并同一实体的事实与状态变化，保留全部内容及原有确定程度、可见性、知情范围；这些边界不兼容时请用户核对。";
      repairable = true;
    } else if (/没有唯一的更新目标|重名或身份候选/.test(reason)) {
      action = "读取已有候选，只有原文明示唯一身份时补 target_id；禁止猜测目标或改成 new 规避重名。";
      repairable = true;
    }
    return { reason, fields: issues.filter((issue) => issue.message === reason).map(({ code, path }) => ({ code, path })), action, repairable };
  });
  return {
    repairs,
    retry_policy: "本次已明确未写入。没有跨月/跨赛季禁令，也没有服务器重试次数锁。仅当所有原因均能依据真实原文修正时，保留 mutation_id、核对快照，先通过只读 prepare_story_update 校验修正后的参数，再调用 save_story_update；有新修正依据才重试，连续两次没有减少错误项则停止。不重复相同参数、不漏掉被拦截事实、不降低检查。仍失败则向用户简短说明实际 code/path 和缺口（不要揭示暗档原文），不能自创日期跨度或次数限制。超时或写入状态未知时先 inspect_commit_status，不能套用本规则。",
    completion_policy: "准备工具的 ready_to_save 仍未写入；用户仅要求诊断或预览时不能继续保存。只有 saved/already_saved 且 verified=true 才报告《Worldbook》保存成功。Markdown 或本地文件只能称备份，不能替代世界书写入。缺少 save_story_update 时明确报告工具连接未同步，不能假装完成或用只读入口写入。",
  };
}
