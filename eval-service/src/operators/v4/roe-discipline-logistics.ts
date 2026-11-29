/**
 * F1 V4 一库算子脚本库 — ROE 交战纪律与油料经济性域（Tier-1 实证算子，共 5 项）
 *
 * 严格对齐：
 * 1. `sim-output-fields/01-event-exporter-csv-db.md` & `f1-output-catalog.json` 44 表 333 列真实字段名
 * 2. `eval-service/AGENTS.md` 工程铁律：
 *    - 全部为 `layer: 'fact'`、`engineKind: 'python_script'`
 *    - Fail-Closed 实证门控（缺必需表、空数据或关键实证字段缺失时严禁伪造默认值）
 *    - 显式过滤 `UnitType == "武器"` / `"Weapon"`，防止导弹/弹药误算为作战平台
 *    - 统一调用沙箱预注入的 `parse_f1_time()` 解析绝对时间与跨天 C# TimeSpan
 *    - 零 eval / 零危险导入 / 零 dunder 访问，严格通过 `python_worker.py` AST 安全沙箱
 *
 * 包含 5 项 Tier-1 算子：
 * 1. `roe.wra_engagement_compliance`  — 武器交战规则（WRA）遵从率 (Ch.8 / compliance / MOE / c2)
 * 2. `roe.emcon_emission_discipline`  — 电磁静默（EMCON）辐射纪律遵从率 (Ch.8 / compliance / MOP / survivability)
 * 3. `roe.pid_before_fire_rate`       — 开火前明确识别（PID）合规率 (Ch.8 / compliance / MOE / c2)
 * 4. `cost.fuel_reserve_min_ratio`    — 作战单元最低剩油比与油料安全状态 (Ch.3 / cost / MOP / cost)
 * 5. `cost.monetary_exchange_ratio`   — 经济交换比（平台战损与弹药消耗成本） (Ch.3 / cost / MOFE / cost)
 */

import type { V4OperatorScriptSpec } from './types.ts';

export const V4_ROE_DISCIPLINE_LOGISTICS_OPERATORS: V4OperatorScriptSpec[] = [
  // ──────────────────── 1. WRA 武器交战规则遵从率 ────────────────────
  {
    id: 'roe.wra_engagement_compliance',
    name: '武器交战规则（WRA）遵从率',
    chapter: 8,
    category: 'compliance',
    militaryLevel: 'MOE',
    domainTag: 'c2',
    layer: 'fact',
    engineKind: 'python_script',
    description:
      '8.3 WRA 武器交战规则遵从率：基于 WeaponFired（可选关联 UnitCreated）逐发核验发射射距是否处于 [minRangeNm, maxRangeNm] 区间、以及单次齐射弹数（优先按 SalvoID，缺失时按同平台同目标 5 秒窗聚簇）是否不超过 maxSalvoCount；缺射距字段或无有效发射记录时严格 Fail-Closed 返回 unavailable。',
    requiredTables: ['WeaponFired'],
    optionalTables: ['UnitCreated'],
    tableColumns: {
      WeaponFired: [
        'Time',
        'FiringUnitID',
        'FiringUnitName',
        'FiringUnitType',
        'FiringUnitClass',
        'FiringUnitSide',
        'WeaponID',
        'WeaponName',
        'WeaponType',
        'WeaponClass',
        'TargetContactID',
        'TargetContactActualUnitID',
        'TargetContactRangeHoriz_nm',
        'TargetContactRangeSlant_nm',
        'SalvoID',
      ],
      UnitCreated: ['UnitID', 'UnitName', 'UnitType', 'UnitClass', 'UnitSide', 'Side'],
    },
    parameterPorts: [
      {
        key: 'minRangeNm',
        label: '最小允许射距 (nm)',
        dataType: 'number',
        defaultValue: 5,
        description: 'WRA 规则允许的最小武器发射距离（海里），默认 5 nm',
      },
      {
        key: 'maxRangeNm',
        label: '最大允许射距 (nm)',
        dataType: 'number',
        defaultValue: 120,
        description: 'WRA 规则允许的最大武器发射距离（海里），默认 120 nm',
      },
      {
        key: 'maxSalvoCount',
        label: '单次齐射弹数上限 (枚)',
        dataType: 'number',
        defaultValue: 2,
        description: '同一齐射允许发射的最大弹药数（枚），默认 2',
      },
    ],
    outputColumns: [
      '分方',
      '发射平台型号',
      '武器型号',
      '开火总次数',
      '射距合规次数',
      '齐射合规次数',
      'WRA合规率',
    ],
    pythonCode: `import re
import pandas as pd
import numpy as np

fired = T("WeaponFired")
units = T("UnitCreated")

COLS = [
    "分方",
    "发射平台型号",
    "武器型号",
    "开火总次数",
    "射距合规次数",
    "齐射合规次数",
    "WRA合规率",
]

min_range_nm = float(params.get("minRangeNm", 5))
max_range_nm = float(params.get("maxRangeNm", 120))
max_salvo_count = int(float(params.get("maxSalvoCount", 2)))

WEAPON_TYPES = {"武器", "weapon", "weapons", "missile", "munitions", "torpedo", "bomb"}

def _is_weapon(val):
    if pd.isna(val):
        return False
    return str(val).strip().lower() in WEAPON_TYPES

def _clean_weapon_model(w_class, w_name):
    if pd.notna(w_class) and str(w_class).strip():
        return re.sub(r"\\s+#\\d+$", "", str(w_class).strip())
    if pd.notna(w_name) and str(w_name).strip():
        return re.sub(r"\\s+#\\d+$", "", str(w_name).strip())
    return "未知武器"

if fired.empty:
    raise ValueError("WeaponFired 表为空，缺少实证发射事件（Fail-Closed）")

has_horiz = "TargetContactRangeHoriz_nm" in fired.columns
has_slant = "TargetContactRangeSlant_nm" in fired.columns
if not (has_horiz or has_slant):
    raise ValueError("WeaponFired 缺少射距字段 TargetContactRangeHoriz_nm / TargetContactRangeSlant_nm，无法评估 WRA 合规性（Fail-Closed）")

# 构造可选 UnitCreated 查找表（用于剔除武器平台与补齐型号/分方）
unit_type_map = {}
unit_class_map = {}
unit_side_map = {}
if not units.empty and "UnitID" in units.columns:
    u_dedup = units.dropna(subset=["UnitID"]).copy()
    u_dedup["_uid_l"] = u_dedup["UnitID"].astype(str).str.strip().str.lower()
    u_dedup = u_dedup.drop_duplicates("_uid_l")
    if "UnitType" in u_dedup.columns:
        unit_type_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitType"]))
    if "UnitClass" in u_dedup.columns:
        unit_class_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitClass"].fillna("").astype(str)))
    us_col = "UnitSide" if "UnitSide" in u_dedup.columns else ("Side" if "Side" in u_dedup.columns else None)
    if us_col:
        unit_side_map = dict(zip(u_dedup["_uid_l"], u_dedup[us_col].fillna("").astype(str)))

df = fired.copy()
if "FiringUnitID" in df.columns:
    df["_fuid_l"] = df["FiringUnitID"].fillna("").astype(str).str.strip().str.lower()
else:
    df["_fuid_l"] = ""

# 显式剔除发射平台本身为武器的记录
if "FiringUnitType" in df.columns:
    df = df[~df["FiringUnitType"].map(_is_weapon)].copy()
if unit_type_map:
    df = df[~df["_fuid_l"].map(lambda k: _is_weapon(unit_type_map.get(k)))].copy()

if df.empty:
    raise ValueError("剔除武器实体后 WeaponFired 无有效平台发射记录（Fail-Closed）")

# 合并水平射距与斜距，缺失全量射距时 Fail-Closed
horiz_ser = pd.to_numeric(df["TargetContactRangeHoriz_nm"], errors="coerce") if has_horiz else pd.Series(np.nan, index=df.index)
slant_ser = pd.to_numeric(df["TargetContactRangeSlant_nm"], errors="coerce") if has_slant else pd.Series(np.nan, index=df.index)
df["_range_nm"] = horiz_ser.fillna(slant_ser)

if not bool(df["_range_nm"].notna().any()):
    raise ValueError("WeaponFired 射距字段全部为空/无效数值，无法评估 WRA 合规性（Fail-Closed）")

# 归一化分方、平台型号、武器型号
raw_side = C(df, "FiringUnitSide", "").fillna("").astype(str).str.strip()
mapped_side = df["_fuid_l"].map(unit_side_map).fillna("").astype(str).str.strip()
df["_side"] = np.where(raw_side != "", raw_side, np.where(mapped_side != "", mapped_side, "未知"))

raw_cls = C(df, "FiringUnitClass", "").fillna("").astype(str).str.strip()
mapped_cls = df["_fuid_l"].map(unit_class_map).fillna("").astype(str).str.strip()
raw_name = C(df, "FiringUnitName", "").fillna("").astype(str).str.strip()
df["_platform_model"] = np.where(
    raw_cls != "",
    raw_cls,
    np.where(mapped_cls != "", mapped_cls, np.where(raw_name != "", raw_name, "未知平台")),
)

w_cls_ser = C(df, "WeaponClass", np.nan)
w_name_ser = C(df, "WeaponName", np.nan)
df["_weapon_model"] = [_clean_weapon_model(wc, wn) for wc, wn in zip(w_cls_ser, w_name_ser)]

# 射距合规判定
df["_range_ok"] = df["_range_nm"].notna() & (df["_range_nm"] >= min_range_nm) & (df["_range_nm"] <= max_range_nm)

# 齐射归组与合规判定（优先使用 SalvoID；空 SalvoID 时按同平台同目标同武器 5 秒时间窗聚簇）
raw_salvo = C(df, "SalvoID", "").fillna("").astype(str).str.strip()
has_time = "Time" in df.columns
df["_t"] = parse_f1_time(df["Time"]) if has_time else pd.NaT

tgt_ser = C(df, "TargetContactID", "").fillna("").astype(str).str.strip()
if "TargetContactActualUnitID" in df.columns:
    alt_tgt = df["TargetContactActualUnitID"].fillna("").astype(str).str.strip()
    tgt_ser = np.where(tgt_ser != "", tgt_ser, alt_tgt)
df["_tgt"] = tgt_ser
df["_salvo_key"] = ""

has_sid_mask = raw_salvo != ""
if bool(has_sid_mask.any()):
    df.loc[has_sid_mask, "_salvo_key"] = (
        "SID|"
        + df.loc[has_sid_mask, "_side"].astype(str)
        + "|"
        + df.loc[has_sid_mask, "_fuid_l"].astype(str)
        + "|"
        + raw_salvo.loc[has_sid_mask]
    )

no_sid_mask = ~has_sid_mask
if bool(no_sid_mask.any()):
    sub = df.loc[no_sid_mask, ["_side", "_fuid_l", "_tgt", "_weapon_model", "_t"]].copy()
    sub["_orig_idx"] = sub.index
    sub = sub.sort_values(["_side", "_fuid_l", "_tgt", "_weapon_model", "_t", "_orig_idx"], kind="mergesort")
    cluster_keys = {}
    cluster_seq = 0
    for (_, _, _, _), grp in sub.groupby(["_side", "_fuid_l", "_tgt", "_weapon_model"], sort=False):
        prev_t = None
        for idx_v, tv in zip(grp["_orig_idx"], grp["_t"]):
            if prev_t is None or pd.isna(tv) or pd.isna(prev_t):
                cluster_seq += 1
            else:
                if (tv - prev_t).total_seconds() > 5.0:
                    cluster_seq += 1
            cluster_keys[idx_v] = "WIN|" + str(cluster_seq)
            prev_t = tv
    df.loc[no_sid_mask, "_salvo_key"] = df.loc[no_sid_mask].index.map(cluster_keys)

salvo_sizes = df.groupby("_salvo_key")["_salvo_key"].transform("size")
df["_salvo_ok"] = salvo_sizes <= max_salvo_count
df["_both_ok"] = df["_range_ok"] & df["_salvo_ok"]

rows = []
for (side_v, plat_v, wpn_v), g in df.groupby(["_side", "_platform_model", "_weapon_model"], sort=False):
    total_cnt = int(len(g))
    range_cnt = int(g["_range_ok"].sum())
    salvo_cnt = int(g["_salvo_ok"].sum())
    both_cnt = int(g["_both_ok"].sum())
    rows.append(
        {
            "分方": str(side_v),
            "发射平台型号": str(plat_v),
            "武器型号": str(wpn_v),
            "开火总次数": total_cnt,
            "射距合规次数": range_cnt,
            "齐射合规次数": salvo_cnt,
            "WRA合规率": round(both_cnt / total_cnt, 4) if total_cnt > 0 else 0.0,
        }
    )

output_df = pd.DataFrame(rows, columns=COLS)
`.trim(),
  },

  // ──────────────────── 2. EMCON 电磁静默辐射纪律遵从率 ────────────────────
  {
    id: 'roe.emcon_emission_discipline',
    name: '电磁静默（EMCON）辐射纪律遵从率',
    chapter: 8,
    category: 'compliance',
    militaryLevel: 'MOP',
    domainTag: 'survivability',
    layer: 'fact',
    engineKind: 'python_script',
    description:
      '8.4 EMCON 电磁静默辐射纪律遵从率：基于 ComponentStatusChanged（可选关联 UnitCreated 与 SensorCreated），严格剔除武器实体（UnitType=="武器"）及无源被动传感器（ESM/RWR/IRST/光电等），使用 parse_f1_time() 对多传感器有源辐射区间取并集并按静默管控窗切片，计算单装电磁静默遵从率。',
    requiredTables: ['ComponentStatusChanged'],
    optionalTables: ['UnitCreated', 'SensorCreated'],
    tableColumns: {
      ComponentStatusChanged: [
        'Time',
        'ComponentID',
        'ComponentName',
        'ComponentStatus',
        'SensorIsActive',
        'PlatformID',
        'PlatformName',
        'UnitID',
        'UnitName',
        'Side',
      ],
      UnitCreated: ['UnitID', 'UnitName', 'UnitType', 'UnitSide', 'Side'],
      SensorCreated: [
        'Time',
        'UnitID',
        'UnitName',
        'SensorID',
        'SensorName',
        'SensorStatus',
        'SensorIsActive',
      ],
    },
    parameterPorts: [
      {
        key: 'silentWindowStartSec',
        label: '静默窗口起始偏移 (秒)',
        dataType: 'number',
        defaultValue: 0,
        description: '相对推演观测起始时间的静默窗口起点（秒），默认 0',
      },
      {
        key: 'silentWindowEndSec',
        label: '静默窗口结束偏移 (秒)',
        dataType: 'number',
        defaultValue: 0,
        description: '相对推演观测起始时间的静默窗口终点（秒）；<= 0 表示覆盖全观测周期',
      },
    ],
    outputColumns: [
      '分方',
      '单元ID',
      '单元名',
      '主动辐射时长_秒',
      '总观测时长_秒',
      '电磁静默遵从率',
    ],
    pythonCode: `import pandas as pd
import numpy as np

comp = T("ComponentStatusChanged")
units = T("UnitCreated")
sensors = T("SensorCreated")

COLS = [
    "分方",
    "单元ID",
    "单元名",
    "主动辐射时长_秒",
    "总观测时长_秒",
    "电磁静默遵从率",
]

silent_start_sec = float(params.get("silentWindowStartSec", 0))
silent_end_sec = float(params.get("silentWindowEndSec", 0))

WEAPON_TYPES = {"武器", "weapon", "weapons", "missile", "munitions", "torpedo", "bomb"}
PASSIVE_KEYWORDS = (
    "esm",
    "rwr",
    "irst",
    "flir",
    "passive",
    "optical",
    "eyeball",
    "visual",
    "infrared",
    "eo ",
    "eo/",
    "tv camera",
    "laser warning",
    "无源",
    "被动",
    "光电",
    "红外",
    "目视",
    "告警接收",
)
ACTIVE_OVERRIDE_KEYWORDS = ("active", "radar", "jammer", "oecm", "decm", "有源", "主动", "雷达", "干扰机")

def _is_weapon(val):
    if pd.isna(val):
        return False
    return str(val).strip().lower() in WEAPON_TYPES

def _parse_bool(val):
    if pd.isna(val):
        return None
    if isinstance(val, (bool, np.bool_)):
        return bool(val)
    s = str(val).strip().lower()
    if s in ("true", "1", "yes", "on", "active", "emitting", "operational_active"):
        return True
    if s in ("false", "0", "no", "off", "inactive", "silent"):
        return False
    return None

def _is_passive_sensor(name):
    if pd.isna(name):
        return False
    s = str(name).strip().lower()
    if not s:
        return False
    for kw in ACTIVE_OVERRIDE_KEYWORDS:
        if kw in s:
            return False
    for kw in PASSIVE_KEYWORDS:
        if kw in s:
            return True
    return False

def _merge_intervals(intervals):
    if not intervals:
        return []
    ordered = sorted(intervals, key=lambda x: x[0])
    merged = [ordered[0]]
    for s, e in ordered[1:]:
        ps, pe = merged[-1]
        if s <= pe:
            if e > pe:
                merged[-1] = (ps, e)
        else:
            merged.append((s, e))
    return merged

if comp.empty:
    raise ValueError("ComponentStatusChanged 表为空，无法评估电磁静默纪律（Fail-Closed）")
plat_id_col = "PlatformID" if "PlatformID" in comp.columns else ("UnitID" if "UnitID" in comp.columns else None)
plat_name_col = "PlatformName" if "PlatformName" in comp.columns else ("UnitName" if "UnitName" in comp.columns else None)
comp_side_col = "UnitSide" if "UnitSide" in comp.columns else ("Side" if "Side" in comp.columns else None)
if plat_id_col is None or "Time" not in comp.columns:
    raise ValueError("ComponentStatusChanged 缺少必需列 PlatformID/UnitID 或 Time（Fail-Closed）")

# 构造单元元信息与武器剔除映射
unit_type_map = {}
unit_name_map = {}
unit_side_map = {}
unit_display_id = {}
if not units.empty and "UnitID" in units.columns:
    u_dedup = units.dropna(subset=["UnitID"]).copy()
    u_dedup["_uid_l"] = u_dedup["UnitID"].astype(str).str.strip().str.lower()
    u_dedup = u_dedup.drop_duplicates("_uid_l")
    unit_display_id = dict(zip(u_dedup["_uid_l"], u_dedup["UnitID"].astype(str)))
    if "UnitType" in u_dedup.columns:
        unit_type_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitType"]))
    if "UnitName" in u_dedup.columns:
        unit_name_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitName"].fillna(u_dedup["UnitID"]).astype(str)))
    us_col = "UnitSide" if "UnitSide" in u_dedup.columns else ("Side" if "Side" in u_dedup.columns else None)
    if us_col:
        unit_side_map = dict(zip(u_dedup["_uid_l"], u_dedup[us_col].fillna("未知").astype(str)))

# 解析可选 SensorCreated（识别传感器名单、无源判定与初始有源状态）
known_sensor_ids = set()
sensor_name_map = {}
sensor_init_events = []
all_timestamps = []

if not sensors.empty and {"UnitID", "SensorID"}.issubset(sensors.columns):
    s_df = sensors.dropna(subset=["UnitID", "SensorID"]).copy()
    s_df["_uid_l"] = s_df["UnitID"].astype(str).str.strip().str.lower()
    s_df["_sid_l"] = s_df["SensorID"].astype(str).str.strip().str.lower()
    if "Time" in s_df.columns:
        s_df["_t"] = parse_f1_time(s_df["Time"])
        valid_st = s_df["_t"].dropna()
        if not valid_st.empty:
            all_timestamps.extend(valid_st.tolist())
    else:
        s_df["_t"] = pd.NaT

    for _, srow in s_df.iterrows():
        uid_l = str(srow["_uid_l"])
        sid_l = str(srow["_sid_l"])
        if _is_weapon(unit_type_map.get(uid_l)):
            continue
        sname = str(srow["SensorName"]) if "SensorName" in s_df.columns and pd.notna(srow["SensorName"]) else ""
        known_sensor_ids.add(sid_l)
        if sname:
            sensor_name_map[sid_l] = sname
        if uid_l not in unit_display_id:
            unit_display_id[uid_l] = str(srow["UnitID"])
        if uid_l not in unit_name_map and "UnitName" in s_df.columns and pd.notna(srow["UnitName"]):
            unit_name_map[uid_l] = str(srow["UnitName"])
        if not _is_passive_sensor(sname):
            init_act = _parse_bool(srow["SensorIsActive"]) if "SensorIsActive" in s_df.columns else None
            if init_act is not None:
                sensor_init_events.append((uid_l, sid_l, srow["_t"], init_act))

c_df = comp.dropna(subset=[plat_id_col]).copy()
c_df["_uid_l"] = c_df[plat_id_col].astype(str).str.strip().str.lower()
c_df["_t"] = parse_f1_time(c_df["Time"])
c_df = c_df.dropna(subset=["_t"])

# 显式剔除武器平台
c_df = c_df[~c_df["_uid_l"].map(lambda k: _is_weapon(unit_type_map.get(k)))].copy()

if c_df.empty:
    raise ValueError("ComponentStatusChanged 无有效非武器平台的时间序列记录（Fail-Closed）")

all_timestamps.extend(c_df["_t"].tolist())
t_min = min(all_timestamps)
t_max = max(all_timestamps)

win_start = t_min + pd.Timedelta(seconds=max(0.0, silent_start_sec))
if silent_end_sec > 0:
    win_end = t_min + pd.Timedelta(seconds=silent_end_sec)
else:
    win_end = t_max

if win_end < win_start:
    raise ValueError("静默窗口配置无效：silentWindowEndSec 小于 silentWindowStartSec")

total_obs_sec = max(0.0, (win_end - win_start).total_seconds())

# 补全单元显示名、分方与 ID
for _, crow in c_df.iterrows():
    uid_l = str(crow["_uid_l"])
    if uid_l not in unit_display_id:
        unit_display_id[uid_l] = str(crow[plat_id_col])
    if uid_l not in unit_name_map and plat_name_col is not None and pd.notna(crow[plat_name_col]):
        unit_name_map[uid_l] = str(crow[plat_name_col])
    if uid_l not in unit_side_map and comp_side_col is not None and pd.notna(crow[comp_side_col]):
        s_val = str(crow[comp_side_col]).strip()
        if s_val:
            unit_side_map[uid_l] = s_val

# 按 (uid_l, comp_id_l) 收集所有有源传感器的状态跳变时间线
events_by_unit_sensor = {}
observed_units = []
seen_units = set()

def _touch_unit(uid_l):
    if uid_l not in seen_units:
        seen_units.add(uid_l)
        observed_units.append(uid_l)

for uid_l, sid_l, st_t, init_act in sensor_init_events:
    _touch_unit(uid_l)
    eff_t = st_t if pd.notna(st_t) else t_min
    events_by_unit_sensor.setdefault((uid_l, sid_l), []).append((eff_t, 0, init_act))

c_df["_ord"] = np.arange(len(c_df))
for _, crow in c_df.iterrows():
    uid_l = str(crow["_uid_l"])
    _touch_unit(uid_l)
    cid_raw = crow["ComponentID"] if "ComponentID" in c_df.columns and pd.notna(crow["ComponentID"]) else ""
    cid_l = str(cid_raw).strip().lower() if str(cid_raw).strip() else "_default_sensor"
    cname = str(crow["ComponentName"]) if "ComponentName" in c_df.columns and pd.notna(crow["ComponentName"]) else sensor_name_map.get(cid_l, "")

    act_flag = _parse_bool(crow["SensorIsActive"]) if "SensorIsActive" in c_df.columns else None
    if act_flag is None:
        # 跳过非传感器组件（如发动机、挂架等无 SensorIsActive 语义的记录）
        continue
    if _is_passive_sensor(cname):
        # 排除 ESM/RWR/IRST/光电等无源被动传感器
        continue
    events_by_unit_sensor.setdefault((uid_l, cid_l), []).append((crow["_t"], int(crow["_ord"]) + 1, act_flag))

rows = []
for uid_l in observed_units:
    unit_intervals = []
    any_active_point = False
    for (u_key, _cid), ev_list in events_by_unit_sensor.items():
        if u_key != uid_l:
            continue
        ev_list_sorted = sorted(ev_list, key=lambda x: (x[0], x[1]))
        cur_on = None
        for ev_t, _, is_act in ev_list_sorted:
            if is_act:
                any_active_point = True
                if cur_on is None:
                    cur_on = ev_t
            else:
                if cur_on is not None:
                    if ev_t > cur_on:
                        unit_intervals.append((cur_on, ev_t))
                    cur_on = None
        if cur_on is not None and win_end > cur_on:
            unit_intervals.append((cur_on, win_end))

    clipped = []
    for s_t, e_t in unit_intervals:
        cs = s_t if s_t >= win_start else win_start
        ce = e_t if e_t <= win_end else win_end
        if ce > cs:
            clipped.append((cs, ce))

    merged = _merge_intervals(clipped)
    active_sec = sum((e - s).total_seconds() for s, e in merged)
    if total_obs_sec > 0.0:
        active_sec = min(active_sec, total_obs_sec)
        discipline_rate = round(max(0.0, min(1.0, 1.0 - active_sec / total_obs_sec)), 4)
    else:
        discipline_rate = 0.0 if any_active_point else 1.0

    rows.append(
        {
            "分方": str(unit_side_map.get(uid_l, "未知")),
            "单元ID": str(unit_display_id.get(uid_l, uid_l)),
            "单元名": str(unit_name_map.get(uid_l, unit_display_id.get(uid_l, uid_l))),
            "主动辐射时长_秒": round(float(active_sec), 2),
            "总观测时长_秒": round(float(total_obs_sec), 2),
            "电磁静默遵从率": float(discipline_rate),
        }
    )

output_df = pd.DataFrame(rows, columns=COLS)
`.trim(),
  },

  // ──────────────────── 3. PID 开火前明确识别合规率 ────────────────────
  {
    id: 'roe.pid_before_fire_rate',
    name: '开火前明确识别（PID）合规率',
    chapter: 8,
    category: 'compliance',
    militaryLevel: 'MOE',
    domainTag: 'c2',
    layer: 'fact',
    engineKind: 'python_script',
    description:
      '8.5 开火前明确识别（PID）合规率：联表核验 WeaponFired 与 DetectionIdentificationChanged（可选关联 UnitCreated），使用 parse_f1_time() 检查每次开火时刻之前目标接触是否已被己方识别至明确分类（KnownType/KnownClass/PreciseID，或 requireExactClass=true 时要求 KnownClass/PreciseID），按分方输出 PID 合规率。',
    requiredTables: ['WeaponFired', 'DetectionIdentificationChanged'],
    optionalTables: ['UnitCreated'],
    tableColumns: {
      WeaponFired: [
        'Time',
        'FiringUnitID',
        'FiringUnitType',
        'FiringUnitSide',
        'WeaponID',
        'TargetContactID',
        'TargetContactActualUnitID',
      ],
      DetectionIdentificationChanged: [
        'Time',
        'ContactID',
        'ContactName',
        'IdentificationStatus',
        'SensorPlatformID',
      ],
      UnitCreated: ['UnitID', 'UnitType', 'UnitSide', 'Side'],
    },
    parameterPorts: [
      {
        key: 'requireExactClass',
        label: '要求精确型号级识别 (KnownClass/PreciseID)',
        dataType: 'boolean',
        defaultValue: false,
        description:
          'false 时 KnownType / KnownClass / PreciseID 均视为通过 PID；true 时仅 KnownClass / PreciseID 视为通过 PID',
      },
    ],
    outputColumns: ['分方', '开火总次数', '明确识别后开火次数', 'PID开火合规率'],
    pythonCode: `import pandas as pd
import numpy as np

fired = T("WeaponFired")
det = T("DetectionIdentificationChanged")
units = T("UnitCreated")

COLS = ["分方", "开火总次数", "明确识别后开火次数", "PID开火合规率"]
require_exact_class = bool(params.get("requireExactClass", False))

WEAPON_TYPES = {"武器", "weapon", "weapons", "missile", "munitions", "torpedo", "bomb"}

def _is_weapon(val):
    if pd.isna(val):
        return False
    return str(val).strip().lower() in WEAPON_TYPES

def _norm_side(val):
    if pd.isna(val):
        return ""
    s = str(val).strip().lower()
    if s in ("红方", "red", "red side", "红"):
        return "red"
    if s in ("蓝方", "blue", "blue side", "蓝"):
        return "blue"
    if s in ("绿方", "green", "green side", "绿"):
        return "green"
    return s

if fired.empty:
    raise ValueError("WeaponFired 表为空，无开火事件可评估 PID 合规率（Fail-Closed）")
if not {"Time", "TargetContactID"}.issubset(fired.columns):
    raise ValueError("WeaponFired 缺少必需列 Time 或 TargetContactID（Fail-Closed）")
if det.empty:
    raise ValueError("DetectionIdentificationChanged 表为空，缺少识别状态实证数据（Fail-Closed）")
if not {"Time", "ContactID", "IdentificationStatus"}.issubset(det.columns):
    raise ValueError("DetectionIdentificationChanged 缺少必需列 Time / ContactID / IdentificationStatus（Fail-Closed）")

if require_exact_class:
    VALID_PID_STATUSES = {"knownclass", "preciseid", "3", "4", "已知型号", "精确识别"}
else:
    VALID_PID_STATUSES = {"knowntype", "knownclass", "preciseid", "2", "3", "4", "已知类型", "已知型号", "精确识别"}

# 单元阵营与类型查找表
unit_type_map = {}
unit_side_map = {}
if not units.empty and "UnitID" in units.columns:
    u_dedup = units.dropna(subset=["UnitID"]).copy()
    u_dedup["_uid_l"] = u_dedup["UnitID"].astype(str).str.strip().str.lower()
    u_dedup = u_dedup.drop_duplicates("_uid_l")
    if "UnitType" in u_dedup.columns:
        unit_type_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitType"]))
    us_col = "UnitSide" if "UnitSide" in u_dedup.columns else ("Side" if "Side" in u_dedup.columns else None)
    if us_col:
        unit_side_map = dict(zip(u_dedup["_uid_l"], u_dedup[us_col].fillna("").astype(str)))

# 解析识别状态达标的最早时间
d = det.dropna(subset=["ContactID"]).copy()
d["_cid_l"] = d["ContactID"].astype(str).str.strip().str.lower()
d["_t"] = parse_f1_time(d["Time"])
d = d.dropna(subset=["_t"])
d["_st_l"] = d["IdentificationStatus"].fillna("").astype(str).str.strip().str.lower()
d_pid = d[d["_st_l"].isin(VALID_PID_STATUSES)].copy()

if "SensorPlatformID" in d_pid.columns and unit_side_map:
    d_pid["_obs_side_raw"] = d_pid["SensorPlatformID"].fillna("").astype(str).str.strip().str.lower().map(unit_side_map).fillna("")
    d_pid["_obs_side_norm"] = d_pid["_obs_side_raw"].map(_norm_side)
else:
    d_pid["_obs_side_norm"] = ""

has_obs_side = bool((d_pid["_obs_side_norm"] != "").any()) if not d_pid.empty else False

earliest_by_side_cid = {}
earliest_global_cid = {}
if not d_pid.empty:
    for cid_l, grp in d_pid.groupby("_cid_l", sort=False):
        t_first_all = grp["_t"].min()
        # 仅当该接触存在无分方归属的探测行，或整体无分方信息时写入全局回退表
        if (not has_obs_side) or bool((grp["_obs_side_norm"] == "").any()):
            earliest_global_cid[str(cid_l)] = t_first_all
        for obs_ns, sgrp in grp[grp["_obs_side_norm"] != ""].groupby("_obs_side_norm", sort=False):
            earliest_by_side_cid[(str(obs_ns), str(cid_l))] = sgrp["_t"].min()

# 清洗开火记录并剔除武器实体发射
f = fired.copy()
f["_fuid_l"] = C(f, "FiringUnitID", "").fillna("").astype(str).str.strip().str.lower()
if "FiringUnitType" in f.columns:
    f = f[~f["FiringUnitType"].map(_is_weapon)].copy()
if unit_type_map:
    f = f[~f["_fuid_l"].map(lambda k: _is_weapon(unit_type_map.get(k)))].copy()

f["_t"] = parse_f1_time(f["Time"])
f = f.dropna(subset=["_t"])
if f.empty:
    raise ValueError("WeaponFired 清洗后无有效时间戳的非武器开火记录（Fail-Closed）")

raw_fside = C(f, "FiringUnitSide", "").fillna("").astype(str).str.strip()
mapped_fside = f["_fuid_l"].map(unit_side_map).fillna("").astype(str).str.strip()
f["_side"] = np.where(raw_fside != "", raw_fside, np.where(mapped_fside != "", mapped_fside, "未知"))
f["_side_norm"] = f["_side"].map(_norm_side)
f["_cid_l"] = f["TargetContactID"].fillna("").astype(str).str.strip().str.lower()

pid_flags = []
for f_t, f_ns, cid_l in zip(f["_t"], f["_side_norm"], f["_cid_l"]):
    if not cid_l:
        pid_flags.append(False)
        continue
    t_pid = earliest_by_side_cid.get((f_ns, cid_l))
    if t_pid is None:
        t_pid = earliest_global_cid.get(cid_l)
    pid_flags.append(bool(t_pid is not None and t_pid <= f_t))

f["_pid_ok"] = pid_flags

rows = []
for side_v, g in f.groupby("_side", sort=False):
    total_cnt = int(len(g))
    pid_cnt = int(g["_pid_ok"].sum())
    rows.append(
        {
            "分方": str(side_v),
            "开火总次数": total_cnt,
            "明确识别后开火次数": pid_cnt,
            "PID开火合规率": round(pid_cnt / total_cnt, 4) if total_cnt > 0 else 0.0,
        }
    )

output_df = pd.DataFrame(rows, columns=COLS)
`.trim(),
  },

  // ──────────────────── 4. 作战单元最低剩油比与油料安全状态 ────────────────────
  {
    id: 'cost.fuel_reserve_min_ratio',
    name: '作战单元最低剩油比与油料安全状态',
    chapter: 3,
    category: 'cost',
    militaryLevel: 'MOP',
    domainTag: 'cost',
    layer: 'fact',
    engineKind: 'python_script',
    description:
      '3.6 作战单元最低剩油比与油料安全状态：基于规范表 FuelConsumed（可选关联 UnitCreated），显式剔除武器实体（UnitType=="武器"），使用 parse_f1_time() 按时间排序追踪每装最低剩余油量与初始油量比值，并依据参数端口 bingoFuelRatio（默认 0.20）输出油料安全状态。',
    requiredTables: ['FuelConsumed'],
    optionalTables: ['UnitCreated'],
    tableColumns: {
      FuelConsumed: [
        'Time',
        'UnitID',
        'UnitName',
        'UnitClass',
        'UnitSide',
        'FuelQuantity',
        'FuelType',
        'MiscInfo',
      ],
      UnitCreated: ['UnitID', 'UnitName', 'UnitType', 'UnitClass', 'UnitSide', 'Side'],
    },
    parameterPorts: [
      {
        key: 'bingoFuelRatio',
        label: '安全返航剩油比阈值 (Bingo Fuel, 0~1)',
        dataType: 'number',
        defaultValue: 0.2,
        description: '最低剩油比低于该阈值触发油料告警，默认 0.20 (20%)',
      },
      {
        key: 'unitInitialFuelTableJson',
        label: '自定义初始油量映射表 (JSON)',
        dataType: 'string',
        defaultValue: '{}',
        description:
          '当 FuelConsumed 无剩余油量列且未携带 InitialFuel 时，按 UnitID/型号/名称 指定初始油量，例如 {"KJ-600 Sea Plate": 5000}',
      },
    ],
    outputColumns: [
      '分方',
      '单元ID',
      '单元名',
      '初始油量',
      '最低剩余油量',
      '最低剩油比',
      '油料安全状态',
    ],
    pythonCode: `import json
import re
import pandas as pd
import numpy as np

fuel = T("FuelConsumed")
units = T("UnitCreated")

COLS = [
    "分方",
    "单元ID",
    "单元名",
    "初始油量",
    "最低剩余油量",
    "最低剩油比",
    "油料安全状态",
]

bingo_ratio = float(params.get("bingoFuelRatio", 0.2))
raw_init_fuel_json = params.get("unitInitialFuelTableJson", "{}")
WEAPON_TYPES = {"武器", "weapon", "weapons", "missile", "munitions", "torpedo", "bomb"}

def _is_weapon(val):
    if pd.isna(val):
        return False
    return str(val).strip().lower() in WEAPON_TYPES

def _extract_misc_init_fuel(series):
    for raw in series:
        if pd.isna(raw):
            continue
        m = re.search(r"(?:initialfuel|maxfuel|totalfuel)\\s*[:=]\\s*([0-9]+(?:\\.[0-9]+)?)", str(raw), re.IGNORECASE)
        if m:
            v = float(m.group(1))
            if v > 0:
                return v
    return None

init_fuel_map_exact = {}
init_fuel_map_lower = {}
parsed_init_map = None
if isinstance(raw_init_fuel_json, dict):
    parsed_init_map = raw_init_fuel_json
elif isinstance(raw_init_fuel_json, str) and raw_init_fuel_json.strip():
    try:
        cand = json.loads(raw_init_fuel_json)
        if isinstance(cand, dict):
            parsed_init_map = cand
    except Exception:
        parsed_init_map = {}

if isinstance(parsed_init_map, dict):
    for fk, fv in parsed_init_map.items():
        try:
            num_v = float(fv)
        except (TypeError, ValueError):
            continue
        k_str = str(fk).strip()
        if k_str and num_v > 0:
            init_fuel_map_exact[k_str] = num_v
            init_fuel_map_lower[k_str.lower()] = num_v

def _lookup_init_fuel(candidates):
    for c in candidates:
        if c is None or (isinstance(c, float) and np.isnan(c)):
            continue
        s = str(c).strip()
        if not s:
            continue
        if s in init_fuel_map_exact:
            return init_fuel_map_exact[s]
        sl = s.lower()
        if sl in init_fuel_map_lower:
            return init_fuel_map_lower[sl]
    return None

if fuel.empty:
    raise ValueError("FuelConsumed 表为空，无法计算最低剩油比（Fail-Closed）")
if "UnitID" not in fuel.columns:
    raise ValueError("FuelConsumed 缺少必需列 UnitID（Fail-Closed）")

rem_col = None
for cand in ("FuelRemaining", "RemainingFuel"):
    if cand in fuel.columns:
        rem_col = cand
        break
if rem_col is None and "FuelQuantity" not in fuel.columns:
    raise ValueError("FuelConsumed 缺少必需油量列 FuelQuantity / FuelRemaining（Fail-Closed）")

# 构造单元元信息与武器剔除映射
unit_type_map = {}
unit_name_map = {}
unit_class_map = {}
unit_side_map = {}
unit_init_fuel_map = {}
if not units.empty and "UnitID" in units.columns:
    u_dedup = units.dropna(subset=["UnitID"]).copy()
    u_dedup["_uid_l"] = u_dedup["UnitID"].astype(str).str.strip().str.lower()
    u_dedup = u_dedup.drop_duplicates("_uid_l")
    if "UnitType" in u_dedup.columns:
        unit_type_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitType"]))
    if "UnitName" in u_dedup.columns:
        unit_name_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitName"].fillna(u_dedup["UnitID"]).astype(str)))
    if "UnitClass" in u_dedup.columns:
        unit_class_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitClass"].fillna("").astype(str)))
    us_col = "UnitSide" if "UnitSide" in u_dedup.columns else ("Side" if "Side" in u_dedup.columns else None)
    if us_col:
        unit_side_map = dict(zip(u_dedup["_uid_l"], u_dedup[us_col].fillna("").astype(str)))
    for ic in ("InitialFuel", "MaxFuel", "TotalFuel"):
        if ic in u_dedup.columns:
            vals = pd.to_numeric(u_dedup[ic], errors="coerce")
            for k, v in zip(u_dedup["_uid_l"], vals):
                if pd.notna(v) and float(v) > 0 and k not in unit_init_fuel_map:
                    unit_init_fuel_map[k] = float(v)

df = fuel.dropna(subset=["UnitID"]).copy()
df["_uid_l"] = df["UnitID"].astype(str).str.strip().str.lower()

# 显式剔除武器实体（UnitType == "武器" / "Weapon"）
if "UnitType" in df.columns:
    df = df[~df["UnitType"].map(_is_weapon)].copy()
if unit_type_map:
    df = df[~df["_uid_l"].map(lambda k: _is_weapon(unit_type_map.get(k)))].copy()

if df.empty:
    raise ValueError("剔除武器实体后 FuelConsumed 无有效作战平台记录（Fail-Closed）")

df["_ord"] = np.arange(len(df))
if "Time" in df.columns:
    df["_t"] = parse_f1_time(df["Time"])
    df = df.sort_values(["_uid_l", "_t", "_ord"], kind="mergesort")
else:
    df = df.sort_values(["_uid_l", "_ord"], kind="mergesort")

init_col = None
for cand in ("InitialFuel", "MaxFuel", "TotalFuel"):
    if cand in df.columns:
        init_col = cand
        break

rows = []
missing_init_count = 0
for uid_l, g in df.groupby("_uid_l", sort=False):
    disp_id = str(g["UnitID"].iloc[0])
    u_name = unit_name_map.get(uid_l, "")
    if not u_name and "UnitName" in g.columns:
        nn = g["UnitName"].dropna()
        if not nn.empty:
            u_name = str(nn.iloc[0])
    if not u_name:
        u_name = disp_id

    u_class = unit_class_map.get(uid_l, "")
    if not u_class and "UnitClass" in g.columns:
        nc = g["UnitClass"].dropna()
        if not nc.empty:
            u_class = str(nc.iloc[0])

    u_side = ""
    if "UnitSide" in g.columns:
        ns = g["UnitSide"].dropna().astype(str).str.strip()
        ns = ns[ns != ""]
        if not ns.empty:
            u_side = str(ns.iloc[0])
    if not u_side:
        u_side = unit_side_map.get(uid_l, "")
    if not u_side:
        u_side = "未知"

    explicit_init = None
    if init_col is not None:
        iv = pd.to_numeric(g[init_col], errors="coerce").dropna()
        iv = iv[iv > 0]
        if not iv.empty:
            explicit_init = float(iv.max())
    if explicit_init is None and uid_l in unit_init_fuel_map:
        explicit_init = unit_init_fuel_map[uid_l]
    if explicit_init is None and "MiscInfo" in g.columns:
        explicit_init = _extract_misc_init_fuel(g["MiscInfo"])
    if explicit_init is None and init_fuel_map_exact:
        explicit_init = _lookup_init_fuel([disp_id, u_class, u_name])

    if rem_col is not None:
        rem_ser = pd.to_numeric(g[rem_col], errors="coerce").dropna()
        if rem_ser.empty:
            continue
        init_fuel = explicit_init if explicit_init is not None else max(float(rem_ser.iloc[0]), float(rem_ser.max()))
        min_rem = max(0.0, float(rem_ser.min()))
    else:
        q_ser = pd.to_numeric(g["FuelQuantity"], errors="coerce").dropna()
        if q_ser.empty:
            continue
        if explicit_init is not None:
            # F1 原生 FuelConsumed.FuelQuantity 为增量消耗；若序列为严格递减大额余量快照则自适应识别
            total_q = float(q_ser.clip(lower=0.0).sum())
            is_rem_snapshot = (
                len(q_ser) >= 2
                and float(q_ser.iloc[0]) <= explicit_init * 1.001
                and float(q_ser.iloc[0]) >= explicit_init * 0.5
                and float(q_ser.iloc[0]) > float(q_ser.iloc[-1])
                and total_q > explicit_init * 1.1
            )
            init_fuel = explicit_init
            if is_rem_snapshot:
                min_rem = max(0.0, float(q_ser.min()))
            else:
                min_rem = max(0.0, explicit_init - total_q)
        else:
            missing_init_count += 1
            continue

    if init_fuel <= 0.0:
        continue

    min_ratio = round(max(0.0, min(1.0, min_rem / init_fuel)), 4)
    if min_ratio >= bingo_ratio:
        fuel_status = "安全"
    elif min_ratio > 0.0 and min_ratio >= bingo_ratio * 0.5:
        fuel_status = "低油告警"
    else:
        fuel_status = "油料危急"

    rows.append(
        {
            "分方": u_side,
            "单元ID": disp_id,
            "单元名": u_name,
            "初始油量": round(float(init_fuel), 2),
            "最低剩余油量": round(float(min_rem), 2),
            "最低剩油比": float(min_ratio),
            "油料安全状态": fuel_status,
        }
    )

if not rows:
    if missing_init_count > 0:
        raise ValueError(
            "FuelConsumed 仅包含单步增量油耗 FuelQuantity，缺少剩余油量列 FuelRemaining 且未提供初始油量（InitialFuel / MiscInfo / unitInitialFuelTableJson），严格 Fail-Closed 拒绝估算剩油比"
        )
    raise ValueError("FuelConsumed 中无有效正油量记录（Fail-Closed）")

output_df = pd.DataFrame(rows, columns=COLS)
`.trim(),
  },

  // ──────────────────── 5. 经济交换比（平台战损与弹药消耗成本） ────────────────────
  {
    id: 'cost.monetary_exchange_ratio',
    name: '经济交换比（平台战损与弹药消耗成本）',
    chapter: 3,
    category: 'cost',
    militaryLevel: 'MOFE',
    domainTag: 'cost',
    layer: 'fact',
    engineKind: 'python_script',
    description:
      '3.7 经济交换比：优先基于规范带 TimelineID/MC_Run 的 UnitDestroyed 结合 WeaponFired（可选关联 UnitCreated 与 SideCreated），在 UnitDestroyed 缺失时回退 Losses；支持 unitPriceTableJson 自定义装备/弹药单价及默认造价参数端口，显式剔除武器实体（UnitType=="武器"/"Weapon"）防误算战损，按分方核算平台损失价值、弹药消耗价值、总作战消耗、敌方损失价值与经济交换比。',
    requiredTables: ['WeaponFired'],
    optionalTables: ['UnitDestroyed', 'Losses', 'UnitCreated', 'SideCreated'],
    tableColumns: {
      UnitDestroyed: ['Time', 'UnitID', 'UnitName', 'UnitClass', 'UnitType', 'UnitSide', 'Side', 'Reason', 'Cause'],
      Losses: ['Time', 'SubjectID', 'DBID', 'SubjectName', 'Side', 'Type', 'Class'],
      WeaponFired: [
        'Time',
        'FiringUnitID',
        'FiringUnitSide',
        'WeaponID',
        'WeaponDBID',
        'WeaponName',
        'WeaponType',
        'WeaponClass',
      ],
      UnitCreated: ['UnitID', 'UnitDBID', 'UnitName', 'UnitType', 'UnitClass', 'UnitSide', 'Side', 'Cost'],
      SideCreated: ['SideName', 'SideID'],
    },
    parameterPorts: [
      {
        key: 'defaultPlatformCost',
        label: '默认平台单价',
        dataType: 'number',
        defaultValue: 50,
        description: '未命中自定义单价表时的单台作战平台默认价值（默认 50）',
      },
      {
        key: 'defaultMunitionCost',
        label: '默认弹药单价',
        dataType: 'number',
        defaultValue: 1.5,
        description: '未命中自定义单价表时的单枚弹药默认价值（默认 1.5）',
      },
      {
        key: 'unitPriceTableJson',
        label: '自定义装备单价表 (JSON)',
        dataType: 'string',
        defaultValue: '{}',
        description: '按型号/名称/DBID 覆盖平台与弹药单价的 JSON 映射，例如 {"J-20": 110, "PL-15": 2.0}',
      },
    ],
    outputColumns: [
      '分方',
      '平台损失价值',
      '弹药消耗价值',
      '总作战消耗',
      '敌方损失价值',
      '经济交换比',
    ],
    pythonCode: `import json
import re
import pandas as pd
import numpy as np

destroyed = T("UnitDestroyed")
losses = T("Losses")
fired = T("WeaponFired")
units = T("UnitCreated")
sides_df = T("SideCreated")

COLS = [
    "分方",
    "平台损失价值",
    "弹药消耗价值",
    "总作战消耗",
    "敌方损失价值",
    "经济交换比",
]

default_platform_cost = float(params.get("defaultPlatformCost", 50))
default_munition_cost = float(params.get("defaultMunitionCost", 1.5))
raw_price_json = params.get("unitPriceTableJson", "{}")

WEAPON_TYPES = {"武器", "weapon", "weapons", "missile", "munitions", "torpedo", "bomb", "guidedweapon", "unguidedweapon"}

def _is_weapon(val):
    if pd.isna(val):
        return False
    return str(val).strip().lower() in WEAPON_TYPES

def _norm_side(val):
    if pd.isna(val):
        return ""
    s = str(val).strip().lower()
    if s in ("红方", "red", "red side", "红"):
        return "red"
    if s in ("蓝方", "blue", "blue side", "蓝"):
        return "blue"
    if s in ("绿方", "green", "green side", "绿"):
        return "green"
    return s

def _strip_serial(name):
    if pd.isna(name):
        return ""
    return re.sub(r"\\s+#\\d+$", "", str(name).strip())

# 解析自定义单价映射表（大小写不敏感索引）
price_map_exact = {}
price_map_lower = {}
parsed_prices = None
if isinstance(raw_price_json, dict):
    parsed_prices = raw_price_json
elif isinstance(raw_price_json, str) and raw_price_json.strip():
    try:
        candidate = json.loads(raw_price_json)
        if isinstance(candidate, dict):
            parsed_prices = candidate
    except Exception:
        parsed_prices = {}

if isinstance(parsed_prices, dict):
    for pk, pv in parsed_prices.items():
        try:
            num_v = float(pv)
        except (TypeError, ValueError):
            continue
        k_str = str(pk).strip()
        if k_str:
            price_map_exact[k_str] = num_v
            price_map_lower[k_str.lower()] = num_v

def _lookup_price(candidates, fallback_val):
    for c in candidates:
        if c is None or (isinstance(c, float) and np.isnan(c)):
            continue
        s = str(c).strip()
        if not s:
            continue
        if s in price_map_exact:
            return price_map_exact[s]
        sl = s.lower()
        if sl in price_map_lower:
            return price_map_lower[sl]
    return fallback_val

if destroyed.empty and losses.empty:
    raise ValueError("UnitDestroyed 与 Losses 均为空，缺少平台战损实证表，无法计算经济交换比（Fail-Closed）")

# 解析可选 UnitCreated 信息
unit_type_map = {}
unit_class_map = {}
unit_dbid_map = {}
unit_side_map = {}
if not units.empty and "UnitID" in units.columns:
    u_dedup = units.dropna(subset=["UnitID"]).copy()
    u_dedup["_uid_l"] = u_dedup["UnitID"].astype(str).str.strip().str.lower()
    u_dedup = u_dedup.drop_duplicates("_uid_l")
    if "UnitType" in u_dedup.columns:
        unit_type_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitType"]))
    if "UnitClass" in u_dedup.columns:
        unit_class_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitClass"].fillna("").astype(str)))
    if "UnitDBID" in u_dedup.columns:
        unit_dbid_map = dict(zip(u_dedup["_uid_l"], u_dedup["UnitDBID"].fillna("").astype(str)))
    us_col = "UnitSide" if "UnitSide" in u_dedup.columns else ("Side" if "Side" in u_dedup.columns else None)
    if us_col:
        unit_side_map = dict(zip(u_dedup["_uid_l"], u_dedup[us_col].fillna("").astype(str)))

# 收集活跃阵营（保留展示名称）
all_sides = []
seen_norm = set()

def _register_side(raw_val):
    if pd.isna(raw_val):
        return
    s = str(raw_val).strip()
    if not s or s.lower() in ("nan", "none", "未知", "unknown"):
        return
    ns = _norm_side(s)
    if ns and ns not in seen_norm:
        seen_norm.add(ns)
        all_sides.append((ns, s))

if not sides_df.empty and "SideName" in sides_df.columns:
    for v in sides_df["SideName"].dropna().tolist():
        _register_side(v)
for v in unit_side_map.values():
    _register_side(v)
if not destroyed.empty:
    ds_col = "UnitSide" if "UnitSide" in destroyed.columns else ("Side" if "Side" in destroyed.columns else None)
    if ds_col:
        for v in destroyed[ds_col].dropna().tolist():
            _register_side(v)
if not losses.empty and "Side" in losses.columns:
    for v in losses["Side"].dropna().tolist():
        _register_side(v)
if not fired.empty and "FiringUnitSide" in fired.columns:
    for v in fired["FiringUnitSide"].dropna().tolist():
        _register_side(v)

if not all_sides:
    raise ValueError("无法识别任何有效作战分方，无法计算经济交换比（Fail-Closed）")

platform_loss_by_side = {ns: 0.0 for ns, _ in all_sides}
munition_cost_by_side = {ns: 0.0 for ns, _ in all_sides}

# 1. 核算各分方平台损失价值（优先使用带 TimelineID/MC_Run 的 UnitDestroyed，缺失时回退 Losses；严格剔除武器实体）
if not destroyed.empty:
    d_df = destroyed.copy()
    if "UnitID" in d_df.columns:
        d_df["_uid_l"] = d_df["UnitID"].fillna("").astype(str).str.strip().str.lower()
        non_empty_uid = d_df["_uid_l"] != ""
        if bool(non_empty_uid.any()):
            d_with_id = d_df[non_empty_uid].drop_duplicates("_uid_l", keep="first")
            d_no_id = d_df[~non_empty_uid]
            d_df = pd.concat([d_with_id, d_no_id], ignore_index=True)
    else:
        d_df["_uid_l"] = ""

    if "UnitType" in d_df.columns:
        d_df = d_df[~d_df["UnitType"].map(_is_weapon)].copy()
    if unit_type_map:
        d_df = d_df[~d_df["_uid_l"].map(lambda k: _is_weapon(unit_type_map.get(k)))].copy()
    if "Reason" in d_df.columns:
        reason_str = d_df["Reason"].fillna("").astype(str).str.lower()
        d_df = d_df[~(reason_str.str.contains("武器通过与", na=False) | reason_str.str.contains("weapon through interaction", na=False))].copy()

    ds_col = "UnitSide" if "UnitSide" in d_df.columns else ("Side" if "Side" in d_df.columns else None)
    for _, row in d_df.iterrows():
        uid_l = str(row["_uid_l"])
        raw_s = str(row[ds_col]).strip() if ds_col is not None and pd.notna(row[ds_col]) else ""
        if not raw_s and uid_l in unit_side_map:
            raw_s = unit_side_map[uid_l]
        ns = _norm_side(raw_s)
        if not ns:
            continue
        if ns not in platform_loss_by_side:
            _register_side(raw_s)
            platform_loss_by_side[ns] = 0.0
            munition_cost_by_side[ns] = 0.0
        u_name_clean = _strip_serial(row["UnitName"]) if "UnitName" in d_df.columns else ""
        cands = [
            unit_dbid_map.get(uid_l),
            row["UnitClass"] if "UnitClass" in d_df.columns else None,
            unit_class_map.get(uid_l),
            u_name_clean,
            row["UnitType"] if "UnitType" in d_df.columns else None,
            unit_type_map.get(uid_l),
        ]
        platform_loss_by_side[ns] += _lookup_price(cands, default_platform_cost)
elif not losses.empty:
    l_df = losses.copy()
    if "Time" in l_df.columns:
        l_df["_t"] = parse_f1_time(l_df["Time"])
    if "SubjectID" in l_df.columns:
        l_df["_sid_l"] = l_df["SubjectID"].fillna("").astype(str).str.strip().str.lower()
        non_empty_id = l_df["_sid_l"] != ""
        if bool(non_empty_id.any()):
            l_with_id = l_df[non_empty_id].drop_duplicates("_sid_l", keep="first")
            l_no_id = l_df[~non_empty_id]
            l_df = pd.concat([l_with_id, l_no_id], ignore_index=True)
    else:
        l_df["_sid_l"] = ""

    if "Type" in l_df.columns:
        l_df = l_df[~l_df["Type"].map(_is_weapon)].copy()
    if unit_type_map:
        l_df = l_df[~l_df["_sid_l"].map(lambda k: _is_weapon(unit_type_map.get(k)))].copy()

    for _, row in l_df.iterrows():
        sid_l = str(row["_sid_l"])
        raw_s = str(row["Side"]).strip() if "Side" in l_df.columns and pd.notna(row["Side"]) else ""
        if not raw_s and sid_l in unit_side_map:
            raw_s = unit_side_map[sid_l]
        ns = _norm_side(raw_s)
        if not ns:
            continue
        if ns not in platform_loss_by_side:
            _register_side(raw_s)
            platform_loss_by_side[ns] = 0.0
            munition_cost_by_side[ns] = 0.0
        cands = [
            row["DBID"] if "DBID" in l_df.columns else None,
            unit_dbid_map.get(sid_l),
            row["Class"] if "Class" in l_df.columns else None,
            unit_class_map.get(sid_l),
            row["SubjectName"] if "SubjectName" in l_df.columns else None,
            row["Type"] if "Type" in l_df.columns else None,
        ]
        platform_loss_by_side[ns] += _lookup_price(cands, default_platform_cost)

# 2. 核算各分方弹药消耗价值（按 WeaponID 去重，剔除重复事件行）
if not fired.empty:
    f_df = fired.copy()
    if "Time" in f_df.columns:
        f_df["_t"] = parse_f1_time(f_df["Time"])
    if "WeaponID" in f_df.columns:
        f_df["_wid_l"] = f_df["WeaponID"].fillna("").astype(str).str.strip().str.lower()
        non_empty_wid = f_df["_wid_l"] != ""
        if bool(non_empty_wid.any()):
            f_with_wid = f_df[non_empty_wid].drop_duplicates("_wid_l", keep="first")
            f_no_wid = f_df[~non_empty_wid]
            f_df = pd.concat([f_with_wid, f_no_wid], ignore_index=True)

    for _, row in f_df.iterrows():
        fuid_l = str(row["FiringUnitID"]).strip().lower() if "FiringUnitID" in f_df.columns and pd.notna(row["FiringUnitID"]) else ""
        raw_s = str(row["FiringUnitSide"]).strip() if "FiringUnitSide" in f_df.columns and pd.notna(row["FiringUnitSide"]) else ""
        if not raw_s and fuid_l in unit_side_map:
            raw_s = unit_side_map[fuid_l]
        ns = _norm_side(raw_s)
        if not ns:
            continue
        if ns not in munition_cost_by_side:
            _register_side(raw_s)
            platform_loss_by_side[ns] = 0.0
            munition_cost_by_side[ns] = 0.0
        w_name_clean = _strip_serial(row["WeaponName"]) if "WeaponName" in f_df.columns else ""
        w_class_clean = _strip_serial(row["WeaponClass"]) if "WeaponClass" in f_df.columns else ""
        cands = [
            row["WeaponDBID"] if "WeaponDBID" in f_df.columns else None,
            w_class_clean,
            w_name_clean,
            row["WeaponType"] if "WeaponType" in f_df.columns else None,
        ]
        munition_cost_by_side[ns] += _lookup_price(cands, default_munition_cost)

# 3. 汇总输出各分方经济交换比
rows = []
for ns, display_side in all_sides:
    p_loss = float(platform_loss_by_side.get(ns, 0.0))
    m_cost = float(munition_cost_by_side.get(ns, 0.0))
    total_own = p_loss + m_cost
    enemy_loss = sum(v for other_ns, v in platform_loss_by_side.items() if other_ns != ns)
    if total_own > 0.0:
        ratio = round(enemy_loss / total_own, 4)
    elif enemy_loss == 0.0:
        ratio = 0.0
    else:
        ratio = np.nan

    rows.append(
        {
            "分方": display_side,
            "平台损失价值": round(p_loss, 2),
            "弹药消耗价值": round(m_cost, 2),
            "总作战消耗": round(total_own, 2),
            "敌方损失价值": round(enemy_loss, 2),
            "经济交换比": ratio,
        }
    )

output_df = pd.DataFrame(rows, columns=COLS)
`.trim(),
  },
];
