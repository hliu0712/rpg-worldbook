import type { World } from "./worldbook";
import { activeRuleSet } from "./rule-lifecycle";

// Bounded literal checks; natural-language meaning still needs model review.
export function checkReply(world: World, text: string, action = "", event = "general") {
  const rules = activeRuleSet(world, action);
  const body = text.normalize("NFKC").toLocaleLowerCase();
  const findings: { rule_id: string; check_index: number; code: string }[] = [];
  const semantic = new Set<string>();
  let evaluated = 0;
  for (const rule of rules.applicable) {
    const checks = rule.ruleControl?.checks ?? [];
    semantic.add(rule.id);
    checks.forEach((check, index) => {
      if (check.when && check.when !== "always" && check.when !== event) return;
      if (check.kind === "semantic") { semantic.add(rule.id); return; }
      evaluated++;
      const value = check.value.normalize("NFKC").toLocaleLowerCase();
      const failed = check.kind === "include" ? !body.includes(value) : check.kind === "exclude" ? body.includes(value)
        : text.trim().split(/\n\s*\n/).filter(Boolean).length > Number(check.value);
      if (failed) findings.push({ rule_id: rule.id, check_index: index, code: check.kind === "include" ? "REQUIRED_TEXT_MISSING" : check.kind === "exclude" ? "FORBIDDEN_TEXT" : "PARAGRAPH_LIMIT" });
    });
  }
  return { status: findings.length || rules.conflicts.length || rules.unresolved_ids.length ? "needs_revision" : semantic.size ? "semantic_review_required" : "checks_passed",
    findings, evaluated_checks: evaluated, semantic_rule_ids: [...semantic], conflicts: rules.conflicts, unresolved_rule_ids: rules.unresolved_ids,
    note: "仅列违规与待语义复核ID；按已读rule_prompt修正。字面通过不证明语义、玩家选择权或知情边界正确。" };
}
