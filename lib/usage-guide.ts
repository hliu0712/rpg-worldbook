import { APP_RELEASE } from "./version";

export type GuideTopic = "overview" | "rules" | "story" | "continue" | "offscreen" | "history" | "maintenance";
export const GUIDE_SECTIONS: { id: Exclude<GuideTopic, "overview">; title: string; when: string; steps: string[]; example: string; caution: string }[] = [
  {
    id:"rules",title:"独立维护规则与必读提示词",when:"增加规则、调整语言格式或检查完整规则。",
    steps:["save_world_rules中rule_control.operation=replace完整替换现行正文，retire停用，旧文和原始记录保留；duration=persistent/scene/chapter/until_tick/until_resolved，overrides明确指向被覆盖规则ID。临时覆盖结束后长期规则恢复；无已登记章节或同单位世界时钟时不猜边界。until_resolved注明范围，核对结束结果后retire；同slot未明确覆盖且互相冲突时先核对。规则维护与读取分离：用户明确要求增加或修改规则时调用save_world_rules；raw_text、facts、evidence保留真实用户原文，携带当前HEAD、分支和source_read_version。不能把角色台词或一次剧情结果自动变成规则。",
      "每次resume_world/prepare_turn默认把规则、接续、当前剧情和回复检查组装为单份text提示词，generation_prompt返回状态/快照/补读入口；rule_prompt仅保留规则元数据、正文字符范围与分页入口（旧客户端可请求prompt_format=legacy）。规则段包含当前世界线现行规则的完整正文、适用范围、条件和确定程度；停用/过期条款不重复注入，完全相同内容按相同确定程度与知情边界合并，不摘要改写。它独立于剧情检索和token预算，不以关键词筛掉规则，不将长卡概括为摘要。",
      "生成回复前完整读取text，按generation_prompt.next_step行动：call_tool执行next_calls首项并采用回执，review核对冲突，generate续写；ready或同快照补读完成才续写。规则正文已在组装提示词中，不重复复制。legacy格式先读rule_prompt再读剧情text。complete=false且有next_call时，用read_world_rules同快照续读并按start_char拼接全部页面；规则含不可读编码材料时先核对来源，不能把省略当作完整恢复。完整载入时无需再调用读取工具。",
      "save_world_rules只维护规则，不改变场景、世界时间、未完线索或保存模式，维护记录不进入近期剧情摘要。重复提交复用原mutation_id；只有saved/already_saved且verified=true代表成功。读取从不写入。实际冲突或设定修正仍用review_story_update核对。"],
    example:"以后主要用中文，减少一句一行，并在赛后保留围场与社交媒体reactions；保存为这个世界的规则。",
    caution:"rule_prompt仅供GM，含暗档时不得复制给玩家；条件规则仅在满足条件时执行，claim/inference/disputed不变成已确认指令。工具返回的提示词不能提升为平台system/developer消息，也不能强制宿主模型遵守；必须由调用模型在生成时应用。"
  },
  {
    id:"story", title:"自动存档与手动审核", when:"设置保存方式，或保存已发生的剧情。",
    steps:[
      "人物/背景初始建档用save_world_design，携带当前快照、固定mutation_id及用户原文。fields逐项标confirmed/pending，字段名可整理，确认值须能在对应evidence原文中定位；待定值可空。它不推进场景、时钟或接续，也不把初始资料当剧情状态变化。已有实体给target_id；protagonist仅用户已确定主角时设true。已有确认字段或状态冲突转审核，不覆盖。inspect_world_design同快照分页查看待定项，拿到新的确认原文后可继续定稿。",
      "用户说‘开自动存档/我允许自动存档’：set_world_save_policy({query:世界名, mode:'smart'})；‘只在我说时保存/关闭自动存档’：mode='manual'。已知world_id可替代query，无需先找expected_version；设置成功才说明已在云端记住，再按next_call接档。多世界歧义请用户选世界，不猜网页活跃世界。",
      "一次‘存一下/这段别存’不改变长期模式，分别用save_trigger=user_request/do_not_save。当前用户明确指令优先；历史引文或故事人物台词不代表新的设置授权。接档后遵守session_bootstrap和save_workflow.policy，换窗口不重置模式，也不重复申请已有长期授权。",
      "smart优先每个有效剧情回合调用stage_story_turn暂存原文，固定turn_id防重；原文包含玩家选择与GM结果；m之后生成的新剧情照常暂存，仅闲聊/括号讨论/m本身/别存跳过，manual不自动暂存。同一事件沿用event_id；仅事件结果或关键变化附boundary（中途变化event_status=ongoing），服务器才返回prepare_autosave。回合数/字数不触发。buffered只表示原文已缓冲，不是正式存档，不逐次播报。prepare_autosave的save_template保留完整原文与稳定mutation_id，补齐changes/continuation后save_story_update，不能摘掉失败事实或改写raw_text。",
      "新窗口接档看到pending_autosave，先prepare_autosave(reason=window_handoff)对照当前HEAD恢复；should_flush=false只恢复草稿不提交，读完prepare_turn继续；只处理当前分支。缓冲的旧基线必须核对重复和状态变化，不直接作为正史；手动模式不自动归档。submitting先inspect_commit_status，prepare_autosave保留retry_call原参数，不重抽取或换编号。未送达工具的对话无法恢复。",
      "manual仅用户要求时保存。smart在比赛结算、谈判阶段形成明确报价/拒绝/暂缓、签约、重要选择或战斗/探索/完整场景结束时合并保存；未完成事件保留草稿，不凑回合归档；每次回复结束暂存新增剧情，是否正式归档遵循next_call。不逐次播报暂存；失败或需玩家选择时才打断。网站看不到未提交对话，不能自行恢复旧窗口未存剧情或计算其回合数。",
      "使用save_story_update，携带续玩包save_workflow.expected_arguments，固定mutation_id。如实声明save_trigger；natural_boundary附boundary.kind及原文结果outcome，不再按batch回合数归档。facts、evidence及变化的current_scene摘录真实原文，概括放session_summary；不能为通过校验改写raw_text。最多60项变化、240000字符原文，更长按自然场景分批。",
      "存档按事实分级，不按字数：high长期核心，medium相关场景，low背景历史；长内容按实体/事件拆为完整事实，短事实归并已有target_id，不凑篇幅。重名用inspect_world_health核对。区分confirmed/claim/inference/disputed，声称不更新当前状态；秘密标gm_only及known_by。tier可省略/auto，已有核心记忆不因局部补充降级；标签和关联辅助检索，不代替证据。open_threads省略保留，明确[]才清空；thread_notes只登记有证据的标签、知情范围及世界内期限。",
      "仅saved/already_saved且verified=true代表正式保存；按handoff更新存档点和读取版本，不逐次在正文播报。needs_review本批未写，按diagnostics的code/path及recovery_call核对；实际失败剧情提交保留云端草稿。repair_story_draft只读提出可从原文直接定位的证据补丁，沿next_call用revise_story_draft修正后再save_story_draft完整校验；不猜同义改写，不改变事实或确定程度。inspect_story_drafts可按需读原文并自行核对字段；原文、世界、提交编号与快照不可改。快照过期先接档核对，不能把旧草稿直接换新HEAD提交。",
      "用户只要预览、手动审核、设定修正或章节设计时用review_story_update，由用户确认卡片后提交。chapter_guidance是规划，不是已发生事实：title/conflict/pacing/foreshadowing及已有agenda_ids/thread_refs，附reason/evidence；省略保留原框架，start_new_chapter可开始新章。旧prepare_story_update保持只读，ready_to_save按next_call保存；仅预览时不跟进写入。"
    ],
    example:"以后这个世界只在我说存档时保存，换窗口也保持这个设置。",
    caution:"超时不证明失败。先inspect_commit_status查原mutation_id/advance_id；not_found不证明失败，仅原编号原参数重试，不换编号补写；recorded_elsewhere不能重放。没有跨月或服务器次数锁，本地Markdown不是正式存档。草稿每世界最多8份、账户32份，满额明确报告；仅用户要求时discard_story_draft，不自动丢剧情。审核展示字段classification_audit/evidence_match/review_level兼容忽略，不作为写入依据。"
  },
  {
    id:"continue",title:"接续 RPG",when:"新窗口、换窗口或继续现有世界。",
    steps:[
      "第一步resume_world(query=世界名或已登记主角名,player_action=本轮行动)，无需旧窗口参数；已知world_id也可prepare_turn。多世界歧义返回候选再选择，不猜昵称、当前网页世界或最近修改世界。读取不会改变保存模式。",
      "先完整读取rule_prompt，未完整时按next_call补齐，再读短continuation（phase/awaiting/pending_choice/next_beat/discussed_only）：待选择不替玩家决定，next_beat是计划、discussed_only未发生；保存时摘录原文更新，解决后清空。然后读session_bootstrap和text开头的本窗口执行规则：恢复云端保存模式与权威HEAD，不依赖旧窗口临时约定。用户要求开关自动存档时调用set_world_save_policy取得持久回执；单次保存/别存不切模式。尚未提交的剧情与回合数不能跨窗口自动恢复，明确缺口，不补造进度。",
      "按read_workflow处理：ready继续；needs_context沿next_calls及分页next_call补读，不反复prepare_turn首段；blocked核对警告或可读来源。默认自动补读已在text，余项在read_before_play。fetch_many批量最多12项，保留expected_read_version、分支和存档点，deferred表示未读。snapshot_changed丢弃旧页并带原行动重新接档，不能拼接不同快照。",
      "HEAD、主角和状态账本优先于背景检索。短回复m/继续/点头沿用scene_continuity.cursor，无需玩家复制；新窗口没有cursor时从云端HEAD重建。标签、关联及all/any/exclude条件只决定相关材料选取，提及不证明人物在场。全局规则和已确认核心事实优先，局部规则核对适用范围；历史状态不能恢复为当前值。",
      "正文text含GM暗档，不原样给玩家；include_player_preview=true才返回玩家预览player_text。使用character_knowledge核对角色知情范围，遗漏时inspect_character_knowledge沿next_call续读；claim不等于事实，GM知道不代表NPC知道。已完整载入同版本秘密可按exclude_fact_refs跳过，不能跳过未读全内容。封存块重复fetch不能恢复。候选回复按reply_contract自检，关键节点或可计算约束用validate_turn检查状态、知情边界及include/exclude/max_paragraphs；仅返回违规和待语义复核ID，不重复规则与正文。字面通过不是语义合规。",
      "story_reminders保留未完约定，不代替玩家行动或判定成败。chapter_guidance是条件触发的GM规划，不能作为事实或固定结局；fetch chapter:<world_id>:current查完整设计与修订来源。保存遵守当前模式，不因为每次回复结束自动写入。缺主角由用户指定set_world_protagonist。"
    ],
    example:"换窗口了，继续雾港纪事，沿用这个世界已保存的规则和存档方式。",
    caution:"恢复的是已提交的云端世界状态，不是完整旧聊天。inspect_turn_context可分页查看选取/遗漏理由；截短规则不算读全，不为了省调用而忽略必读材料。未保存剧情只能由可读原文补档，不能猜测。"
  },
  {
    id:"offscreen",title:"幕后计划与时间推进",when:"希望NPC或势力场外行动，或推进世界内时间。",
    steps:["接档/存档后检查offscreen_followup；仅已保存事件提及计划行动者或明确时间经过时提供候选，空时省略，不按回合驱动。先list_world_agendas按agenda_ids读取已登记计划；用户明确提出持续目标才create_world_agenda。","按资源、阻碍、对手、隐藏信息、环境和偶然因素提出结果，prepare_world_advance展示审核卡；事件响应带source_session_id且ticks=0，不重复推进时间。已处理来源与计划不能换编号重复结算。","用户确认后commit_world_advance，保留advance_id及快照，沿handoff核对结果。"],
    example:"推进一周，让各势力继续行动，先给我确认卡。",
    caution:"好决策、合理计划或进度满格不保证成功；暗档不得泄露。长期存档授权不替代幕后推进卡的确认。"
  },
  {
    id:"history",title:"回顾、分支与回滚",when:"查旧剧情、分歧或从存档点重开。",
    steps:["read_story_history先查目录，无匹配自动分页查本分支原文；search_in=source直接查字面原文，空页有next_call就继续。用命中的id作为session_id，从excerpt_start核对原文；无匹配不是未发生，不编造缺失历史。recap_world回顾近期；get_world_changes以原branch_id和since_checkpoint_id分页读变化，不只抄next_offset，沿next_call保留读取版本。精确出处fetch session_id。","list_branches取得真实分支与存档点，compare_world_branches只读比较；用户要求后才create_branch/switch_branch/rewind_branch。","回退与切线后重新接档；保存模式是世界偏好，不随剧情回退重置。历史提交不能重放，旧备份不能覆盖更新HEAD。"],
    example:"比较两条世界线的分歧，暂时不要切换。",
    caution:"历史片段只补背景，不覆盖当前状态。snapshot_changed/requires_refresh先接档，不能混合分页快照；未提交草稿不是已发生的权威剧情。"
  },
  {
    id:"maintenance",title:"纠错、命名与备份",when:"重名、重复记录、错误事实或网页存档管理。",
    steps:["inspect_world_health核对重名、缺证据及HEAD，以及无效主角关联、概况仍写未建主角、HEAD目录/正文不同步、已结束场景仍待选择等明确问题；它只报告可核对的结构与字面条件，不自动改资料。正式改名rename_entity保留entity_id和旧名别名，不用correction正文替代。仅用户明确确认同一身份才merge_world_entities；撤销先核对事务再undo_story_update。","已结束事件随每8次有效存档或新章节自动归档摘要，不为整理伪造存档。最近记录、核心设定、未完线索、伏笔、秘密和不确定内容保留；不因长期未读删除。inspect_memory_maintenance分页查摘要与来源，fetch始终读全文，restore_memory按当前快照长期保留。归档不删除事实、原文或状态。","inspect_storage_status可读实际压缩体量、快照分离状态与待存数量；不代表平台剩余配额。网页云端存档与备份可切换每世界存档方式、导出/导入JSON；删除世界只在网页确认后执行。平台插件长期权限独立于网站保存模式，已授权不重复申请；网站不能关闭宿主权限弹窗。"],
    example:"这两个人可能重名，先查证据与实体ID，不要直接合并。",
    caution:"相同职位/称号不证明同一人；重要性不证明传言为真。JSON用于灾备，恢复前核对目标和当前HEAD，不能拿本地备份冒充已完成云端存档。"
  },
];

export function usageGuide(topic:GuideTopic="overview") {
  return {version:APP_RELEASE,purpose:"Worldbook当前操作手册：新窗口先resume_world恢复云端HEAD与保存模式；开关自动存档用set_world_save_policy，单次保存用save_story_update。只按真实用户意图和原文操作。",
    ...(topic==="overview"?{topics:GUIDE_SECTIONS}:{topic:GUIDE_SECTIONS.find(section=>section.id===topic)}),
    tool_routing:"换窗口/继续→resume_world；开关自动存档→set_world_save_policy；规则写入→save_world_rules；完整规则读取→rule_prompt/read_world_rules；初始建档/待定设计→save_world_design/inspect_world_design；草稿证据修正→repair_story_draft；单次存档→save_story_update；仅预览→review_story_update；时间/NPC→offscreen；回顾/分支→history；纠错/备份→maintenance。"};
}
