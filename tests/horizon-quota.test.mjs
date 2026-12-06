import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  focusCountRange,
  focusRatioBand,
  horizonCountRange,
  horizonQuotaInstruction,
  horizonQuotaRule,
  universalHorizonRange,
} from "../scripts/observatory/horizon-quota.mjs";

const config = {
  generation: {
    minimumItems: 6,
    maximumItems: 10,
    focusRatioMinimum: 0.7,
    focusRatioMaximum: 0.75,
  },
};

test("配额区间：6-10 条的整期里，视野之外只能 2 条（9 条以上可 3 条）", () => {
  assert.deepEqual(focusRatioBand(config).floor.toFixed(2), "0.66");
  assert.deepEqual(focusRatioBand(config).ceiling.toFixed(2), "0.83");
  assert.deepEqual(horizonCountRange(config, 6), { minimum: 2, maximum: 2 });
  assert.deepEqual(horizonCountRange(config, 7), { minimum: 2, maximum: 2 });
  assert.deepEqual(horizonCountRange(config, 8), { minimum: 2, maximum: 2 });
  assert.deepEqual(horizonCountRange(config, 9), { minimum: 2, maximum: 3 });
  assert.deepEqual(horizonCountRange(config, 10), { minimum: 2, maximum: 3 });
  // 所有允许条数的交集就是「固定 2 条」——提示词只能这样写，写 3 条必然在短整期挂掉。
  assert.deepEqual(universalHorizonRange(config), { minimum: 2, maximum: 2 });
});

test("2026-12-04 的失败可以复现：6 条里 3 条视野之外就是 0.50，低于下限", () => {
  const range = focusCountRange(config, 6);
  const focusCount = 6 - 3;
  assert.equal(focusCount, 3);
  assert.ok(focusCount < range.minimum);
  assert.equal((focusCount / 6).toFixed(2), "0.50");
  // 7 条里 3 条视野之外 = 0.57，同样低于下限。
  assert.equal(((7 - 3) / 7).toFixed(2), "0.57");
  assert.ok(7 - 3 < focusCountRange(config, 7).minimum);
});

test("按提示词给的条数写，任何允许的整期长度都能过闸门", () => {
  for (let itemCount = config.generation.minimumItems; itemCount <= config.generation.maximumItems; itemCount += 1) {
    const focusRange = focusCountRange(config, itemCount);
    const horizonRange = horizonCountRange(config, itemCount);
    for (let horizonCount = horizonRange.minimum; horizonCount <= horizonRange.maximum; horizonCount += 1) {
      const focusCount = itemCount - horizonCount;
      assert.ok(focusCount >= focusRange.minimum && focusCount <= focusRange.maximum,
        `${itemCount} 条里 ${horizonCount} 条视野之外算出 ${focusCount} 条目之所及，超出 ${focusRange.minimum}-${focusRange.maximum}`);
    }
  }
});

test("候选不够时不要求凑数：只有 1 条视野之外就说不要选", () => {
  assert.equal(horizonQuotaRule(config, 0), "本期不选视野之外");
  const single = horizonQuotaRule(config, 1);
  assert.match(single, /本期不选视野之外/);
  // 闸门同一条件：候选少于「整期条数 - 目之所及上限」时跳过判罚，不会和提示词打架。
  for (let itemCount = 6; itemCount <= 10; itemCount += 1) {
    assert.ok(1 < itemCount - focusCountRange(config, itemCount).maximum);
  }
  assert.match(horizonQuotaInstruction(config, 0), /没有可用的视野之外条目/);
});

test("候选够用时会写出「9 条以上才可 3 条」，不再给通用的 3 条建议", () => {
  const rule = horizonQuotaRule(config, 5);
  assert.match(rule, /固定 2 条视野之外/);
  assert.match(rule, /整期写到 9 条以上时可以 3 条/);
  assert.doesNotMatch(rule, /建议 3 条/);
  assert.match(horizonQuotaInstruction(config, 5), /66%-83%/);
});

test("generate.mjs 的提示词与闸门共用同一份配额算术", async () => {
  const source = await fs.readFile(path.join(import.meta.dirname, "..", "scripts", "observatory", "generate.mjs"), "utf8");
  assert.match(source, /horizonQuotaInstruction\(config/);
  assert.match(source, /focusCountRange\(config, itemCount\)/);
  // 旧的两处各自为政必须消失，否则比例与条数还会再次分叉。
  assert.doesNotMatch(source, /horizonSuggested/);
  assert.doesNotMatch(source, /建议 \$\{horizonSuggested\} 条/);
});
