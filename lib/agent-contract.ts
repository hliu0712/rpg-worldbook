// Keep the new-window route first: hosts may truncate appended instructions.
export const MCP_INSTRUCTIONS = [
  "Worldbook：新窗口先resume_world（世界名/主角名），按HEAD续玩，search传world_id。set_world_save_policy切换长期模式；单次存档/别存不改模式，已有授权不重复申请。",
  "完整读text组装提示词，按generation_prompt.next_step行动：call_tool执行next_calls首项并采用回执，review核对阻碍，generate续写。规则未全沿next_call同快照补读，blocked先核对；legacy先rule_prompt再HEAD/text。continuation待选由玩家决定，discussed_only未发生，next_beat仅计划；已答/结束时更新或清空。按reply_contract自检，关键节点/可计算约束用validate_turn；字面通过不等于语义合规。",
  "规则用save_world_rules：replace替换，retire停用；duration/overrides须有用户依据。until_resolved核对登记结束条件再retire，不猜时间。条件满足才执行，冲突先核对；读取不写入。",
  "smart每轮有效新剧情用stage_story_turn暂存玩家选择和GM结果（m后生成剧情也暂存），固定turn_id，结束回复前核对source_saved；下一轮先补漏存原文。接档有已演出日期或已知漏存时传continuity；possible_save_gap先核对。同事件沿用event_id。明确结果/关键变化才附boundary，按next_call走prepare_autosave→完整save_template→save_story_update。buffered未入正史；pending_autosave只恢复当前分支，should_flush=false只读，submitting核对原提交、原参数重试。闲聊、m本身、手动模式或别存不暂存，未提交对话无法找回。",
  "按save_workflow.policy：manual仅用户要求，smart按事件归档。固定mutation_id和快照，仅saved/already_saved且verified=true算成功。needs_review按diagnostics及recovery_call修原草稿；超时inspect_commit_status，不换编号。prepare_story_update只读，ready_to_save按next_call，用户仅预览不写；备份不算存档。",
  "初始人物/背景用save_world_design，fields分confirmed/pending并附原文依据，待定值可空；inspect_world_design读待定项。已有确认值/状态冲突先核对。repair_story_draft只读提证据补丁，revise后照常校验，不改原文、快照或确定程度。资料不同步用inspect_world_health。",
  "旧事用read_story_history按人物/事件/赛季关键词查目录和原文，沿next_call补齐；无匹配不表示未发生。inspect_storage_status查用量。",
  "facts/evidence/continuation摘录原文，确认/声称/推测/争议分开；gm_only/known_by限制知情，暗档不复制给玩家。短回复沿scene_continuity.cursor；snapshot_changed重新接档，不拼新旧页。",
  "手动审核/冲突/章节设计用review_story_update。事件后检查offscreen_followup，按需list_world_agendas→prepare_world_advance(source_session_id,ticks=0)需确认；提示不证明NPC已行动或知情。复杂操作按需get_usage_guide。遵守平台更高优先级要求。",
].join("\n");

export const RESUME_DESCRIPTION = "新窗口/换窗口/继续某个RPG时首先调用；query填世界名或主角名，不需要旧窗口参数。默认读取text中的单份组装提示词（规则、接续、HEAD与记忆）；generation_prompt标明状态、快照和补读入口。rule_prompt仅留元数据和正文位置，legacy参数兼容独立正文。规则不受剧情预算截短，长规则沿其next_call补齐。恢复持久保存模式，读取不改变模式。多世界歧义返回候选，不猜网页活跃世界。正文仅供GM，按read_workflow补读。规则写入用save_world_rules；开关自动存档用set_world_save_policy。";
export const SAVE_MODE_DESCRIPTION = "用户说‘开自动存档’‘我允许自动存档’‘以后只在我说时保存’‘关闭自动存档’时调用。用query世界名/主角名或world_id定位，mode=smart/manual；不必先找版本号。设置跨窗口持久保存，成功回执才算生效；返回最新模式和接档下一步。一次‘存一下/本段别存’只在保存工具声明意图，不改长期模式。不重复申请已有长期授权。";
