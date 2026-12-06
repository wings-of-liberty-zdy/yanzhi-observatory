/*
 * 「目之所及 / 视野之外」配额的唯一算法，提示词与生成闸门共用。
 *
 * 为什么单独成文件：2026-12-04 一夜连红 5 次，根因是两处各算各的——
 * 提示词按「必须至少 2 条、建议 3 条视野之外」写，闸门却要求目之所及落在 66%-83%。
 * 6 条整期里 3 条视野之外 = 目之所及 0.50，7 条 = 0.57，照提示词写就必挂；
 * 模型少写一点又冲到 0.88-0.89。两边都从这里的整数区间取数，才不会再次分叉。
 *
 * 为什么先算条数再算比例：闸门比的是「条数/条数」，浮点比例在 6-10 条这种小样本上
 * 根本没有落在区间内的整数可达，写成区间判断就等于碰运气。改成整数条数后，
 * 「这一期该放几条」是可以直接写进提示词的确定答案。
 */

/** 闸门对配置值的宽容度：下沿放松 0.04、上沿放松 0.08。要调宽容差只改这里。 */
const FLOOR_TOLERANCE = 0.04;
const CEILING_TOLERANCE = 0.08;

/** 目之所及的允许比例区间（含宽容度）。 */
export function focusRatioBand(config) {
  const generation = config?.generation ?? {};
  const minimum = Number(generation.focusRatioMinimum ?? 0.7);
  const maximum = Number(generation.focusRatioMaximum ?? 0.75);
  return {
    floor: Math.max(0, minimum - FLOOR_TOLERANCE),
    ceiling: Math.min(1, maximum + CEILING_TOLERANCE),
  };
}

/** 整期 n 条时，目之所及可以有哪几条（闭区间，按条数取整）。 */
export function focusCountRange(config, itemCount) {
  const { floor, ceiling } = focusRatioBand(config);
  const count = Math.max(1, Math.floor(Number(itemCount) || 0));
  return {
    minimum: Math.max(1, Math.ceil(floor * count - 1e-9)),
    maximum: Math.min(count, Math.floor(ceiling * count + 1e-9)),
  };
}

/** 整期 n 条时，视野之外必须有哪几条（闭区间，按条数取整）。 */
export function horizonCountRange(config, itemCount) {
  const count = Math.max(1, Math.floor(Number(itemCount) || 0));
  const focus = focusCountRange(config, count);
  return { minimum: count - focus.maximum, maximum: count - focus.minimum };
}

function itemCountBounds(config) {
  const generation = config?.generation ?? {};
  const minimumItems = Math.max(1, Math.floor(Number(generation.minimumItems ?? 6)));
  const maximumItems = Math.max(minimumItems, Math.floor(Number(generation.maximumItems ?? 10)));
  return { minimumItems, maximumItems };
}

/**
 * 对所有允许条数都成立的视野之外条数区间。
 * 例如 6-10 条里，6/7/8 条只能 2 条，9/10 条 2-3 条，交集就是「固定 2 条」。
 */
export function universalHorizonRange(config) {
  const { minimumItems, maximumItems } = itemCountBounds(config);
  const ranges = [];
  for (let count = minimumItems; count <= maximumItems; count += 1) {
    ranges.push(horizonCountRange(config, count));
  }
  return {
    minimum: Math.max(...ranges.map((range) => range.minimum)),
    maximum: Math.min(...ranges.map((range) => range.maximum)),
  };
}

/**
 * 提示词里那句配额约束的短句。availableHorizon 是候选池里视野之外的条数，
 * 候选不够时不能要求模型凑数——凑不出来，闸门就该放过这一期，而不是整期判死。
 */
export function horizonQuotaRule(config, availableHorizon) {
  const available = Math.max(0, Math.floor(Number(availableHorizon) || 0));
  const { minimumItems, maximumItems } = itemCountBounds(config);
  const universal = universalHorizonRange(config);
  if (available === 0) return "本期不选视野之外";
  if (universal.maximum < universal.minimum) {
    // 配置本身让不同条数互相打架（例如下限配得比上限还高）时，只能退化成一句软说明。
    return "视野之外条数按整期条数取整，保证目之所及比例合规";
  }
  const lower = Math.max(universal.minimum, 1);
  const upper = Math.min(available, horizonCountRange(config, maximumItems).maximum);
  if (upper < lower) {
    /*
     * 只有 1 条视野之外时，任何 6-10 条的整期都会把目之所及顶到 0.86-0.90：
     * 放进去必挂，所以这一期干脆不放。数学上没得选，不如把话说死。
     */
    return `本期不选视野之外（候选只有 ${available} 条，放进 ${minimumItems}-${maximumItems} 条的整期会把目之所及顶破上限）`;
  }
  if (upper === lower) return `固定 ${lower} 条视野之外`;
  /*
   * 放宽只对长整期成立：9 条以上才容得下 3 条视野之外。
   * 提示词必须写出「几条以上」，否则模型会把 3 条当成通用建议——
   * 6 条整期里 3 条就是 0.50，正是 2026-12-04 连红的那几次。
   */
  let relaxedFrom = maximumItems;
  for (let count = minimumItems; count <= maximumItems; count += 1) {
    if (horizonCountRange(config, count).maximum >= upper) {
      relaxedFrom = count;
      break;
    }
  }
  return `固定 ${lower} 条视野之外；整期写到 ${relaxedFrom} 条以上时可以 ${upper} 条，${relaxedFrom - 1} 条及以下只能 ${lower} 条`;
}

/** 提示词里完整的配额段落（短句 + 比例区间的硬性说明）。 */
export function horizonQuotaInstruction(config, availableHorizon) {
  const { floor, ceiling } = focusRatioBand(config);
  const floorPercent = Math.round(floor * 100);
  const ceilingPercent = Math.round(ceiling * 100);
  const available = Math.max(0, Math.floor(Number(availableHorizon) || 0));
  if (available === 0) {
    return "本期候选中没有可用的视野之外条目，不要虚构；全部选择目之所及是允许的。";
  }
  return `候选中存在视野之外条目；${horizonQuotaRule(config, available)}。硬性约束：目之所及占比必须落在 ${floorPercent}%-${ceilingPercent}% 之间，超出会被整期判为不合格并重写。`;
}
