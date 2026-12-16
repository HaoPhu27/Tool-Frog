/**
 * Counts Lock / Key roles per KeyId in one raw level, as Unity pairs them:
 * a Lock is the 'lock' role, Key (9) and KeyFrog (11) are both the 'key' role,
 * and Unity only checks that each KeyId occurs on both sides. Board cells and
 * every ListObjects queue (pipe, elevator, chest, BigBox, WaterFlow) count.
 * A multi-cell Lock is one value on its anchor, so it counts once.
 *
 * Pure and shared: the editor's commit / verifyEdit guard imports it as the
 * same function that powers the export checks below.
 *
 * Returns { `KeyId:role`: count } with only non-zero counts, e.g.
 * { '3:lock': 2, '3:key': 1 }; an unreadable value, and one whose KeyId is 0
 * (reported separately, it cannot pair), is skipped.
 */
function countKeyPairs(raw) {
  const counts = {};
  const note = (value) => {
    const v = Number(value);
    if (!Number.isSafeInteger(v) || v <= 0) return;
    const type = Math.trunc(v % 100);
    let role = null;
    let keyId = 0;
    if (type === 10) { role = 'lock'; keyId = Math.trunc(v / 100) % 100; }
    else if (type === 9) { role = 'key'; keyId = Math.trunc(v / 100) % 100; }
    else if (type === 11) { role = 'key'; keyId = Math.trunc(v / 10000) % 100; }
    // KeyId 0 is reported by the validator and cannot pair with anything.
    if (!role || keyId <= 0) return;
    const slot = `${keyId}:${role}`;
    counts[slot] = (counts[slot] || 0) + 1;
  };
  for (const row of Array.isArray(raw?.DataMapTanks) ? raw.DataMapTanks : []) {
    for (const value of (row && Array.isArray(row.Values)) ? row.Values : []) note(value);
  }
  for (const name of ['DataObjectPipes', 'DataObjectElevators', 'DataObjectExpandBoxes', 'DataObjectBigBoxes', 'DataObjectWaterFlows']) {
    for (const owner of (Array.isArray(raw?.[name]) ? raw[name] : [])) {
      if (!owner || typeof owner !== 'object' || !Array.isArray(owner.ListObjects)) continue;
      for (const item of owner.ListObjects) note(item && item.Id);
    }
  }
  return counts;
}

// Checks the Unity DataLevel schema before an in-place export. Draft edits may
// temporarily lack a paired key or an unfinished mechanic until export.
function validateMechanicLevel(raw) {
  const errors = [];
  const map = raw?.DataMapTanks;
  const width = map?.[0]?.Values?.length;
  if (!Array.isArray(map) || !width || map.some(row => !Array.isArray(row?.Values) || row.Values.length !== width)) {
    return ['DataMapTanks phải là một lưới hình chữ nhật có ít nhất một ô.'];
  }
  if (Number(raw.Version) > 1) errors.push('Version mới hơn schema Unity hiện tại.');

  const arrays = {};
  for (const name of ['DataObjectPipes', 'DataObjectExpandBoxes', 'DataObjectElevators', 'DataObjectCurtains', 'DataObjectBigBoxes', 'DataConnections', 'DataBombWalls', 'DataObjectWaterFlows']) {
    if (raw[name] != null && (!Array.isArray(raw[name]) || raw[name].some(row => !row || typeof row !== 'object' || Array.isArray(row)))) {
      errors.push(`${name} phải là danh sách object.`);
    }
    arrays[name] = Array.isArray(raw[name]) ? raw[name].filter(row => row && typeof row === 'object') : [];
  }

  const digit = (value, position) => Math.trunc(value / position) % 100;
  // Ice (7) and Barrel (8) wrap a piece. Lock (10) does NOT: it is a standalone
  // path blocker, {Height}{Width}{ID:D3}{KeyId:D2}{Type:D2}.
  const wrappers = new Set([7, 8]);
  const isPiece = type => type >= 1 && type <= 4;
  // Without abs(), Math.trunc(-2/100) === -0 and ( -0 % 1000 ) === -0, which
  // prints as "-0" in errors. Walls are skipped, but the guard costs nothing.
  const idOf = (value, type) => {
    // Lock (10) and KeyFrog (11) carry ID above the {Height}{Width} digits.
    const scale = wrappers.has(type) ? 100000000 : type === 11 ? 1000000 : [12, 14].includes(type) ? 100 : 10000;
    return Math.trunc(Math.abs(value) / scale) % 1000;
  };
  // Standalone Key / KeyFrog with KeyId 0 would sit in no pair at all; Unity
  // pairs by KeyId > 0, so say so instead of silently ignoring it.
  const keyIdWarn = (label, keyId) => {
    if (Number.isSafeInteger(keyId) && keyId === 0) errors.push(`${label}: chìa cần KeyId > 0 (đang là 0).`);
  };
  const known = new Set();
  const pieces = new Set();
  const bombWalls = new Set();
  const pipes = new Map();
  const chests = new Map();
  let content = false;

  function usePieceId(id, label) {
    // Unity accepts zero for hand-authored files, but positive IDs are shared
    // across board pieces and every queued or hidden piece.
    if (id <= 0) return;
    if (known.has(id)) errors.push(`${label}: trùng ID quân ${id}.`);
    known.add(id);
  }

  // Extra cells reserved by a multi-cell Lock. Unity (DataLevelIO) requires
  // each to be Empty, and two Locks may not share one.
  const lockCells = new Map();
  // The editor authors Locks only as 1x1 or up to 4 cells along one axis.
  const LOCK_MAX = 4;

  for (let y = 0; y < map.length; y++) {
    for (let x = 0; x < width; x++) {
      const v = map[y].Values[x];
      if (!Number.isSafeInteger(v)) { errors.push(`Ô (${x}, ${y}) có mã không hợp lệ.`); continue; }
      if (v <= 0) continue;
      const type = digit(v, 1);
      const id = idOf(v, type);
      const label = `Ô (${x}, ${y})`;
      if (type === 0) continue;
      if (type === 5 || type === 17 || type === 12) {
        const entries = type === 12 ? chests : pipes;
        if (entries.has(id)) errors.push(`${label}: trùng ID ${id} của ${type === 12 ? 'rương' : 'ống'}.`);
        entries.set(id, { x, y, type, direction: digit(v, 100) });
        continue;
      }
      if (type === 10) {
        usePieceId(id, label);
        const keyId = digit(v, 100);
        if (keyId === 0) errors.push(`${label}: Lock cần KeyId > 0.`);
        // Height then Width, one digit each; 0 reads as 1 (DataLevelConvert).
        let other = Math.trunc(v / 10000000);
        const width0 = other % 10; other = Math.trunc(other / 10);
        const height0 = other % 10;
        const lockW = width0 === 0 ? 1 : width0;
        const lockH = height0 === 0 ? 1 : height0;
        if (lockW > 1 && lockH > 1) errors.push(`${label}: Lock chỉ kéo một chiều ngang hoặc dọc (${lockW}×${lockH}).`);
        if (lockW > LOCK_MAX || lockH > LOCK_MAX) errors.push(`${label}: Lock (${lockW}×${lockH}) dài quá ${LOCK_MAX} ô.`);
        if (x + lockW > width || y + lockH > map.length) {
          errors.push(`${label}: Lock (${lockW}×${lockH}) tràn ra ngoài bàn.`);
        } else {
          for (let dy = 0; dy < lockH; dy++) {
            for (let dx = 0; dx < lockW; dx++) {
              if (dx === 0 && dy === 0) continue;
              const cx = x + dx, cy = y + dy;
              const cell = map[cy].Values[cx];
              if (cell !== 0) {
                errors.push(`${label}: ô phụ (${cx}, ${cy}) của Lock phải để trống (đang là ${cell}).`);
                continue;
              }
              const owner = lockCells.get(`${cx},${cy}`);
              if (owner != null) errors.push(`${label}: ô phụ (${cx}, ${cy}) đã thuộc Lock #${owner}.`);
              else lockCells.set(`${cx},${cy}`, id);
            }
          }
        }
        continue;
      }
      if (!isPiece(type) && !wrappers.has(type) && ![9, 11, 13, 14].includes(type)) {
        errors.push(`${label}: mechanic ${type} không hợp lệ trong DataMapTanks.`);
        continue;
      }
      usePieceId(id, label);
      if (isPiece(type)) pieces.add(id);
      if (wrappers.has(type)) {
        if (!isPiece(digit(v, 10000))) errors.push(`${label}: vật bên trong phải là ếch hoặc thức ăn.`);
        if (digit(v, 1000000) === 0) errors.push(`${label}: số lượt hoặc số lớp phải lớn hơn 0.`);
      }
      // Key and KeyFrog are one role: Unity lets either open a Lock.
      if (type === 9) keyIdWarn(label, digit(v, 100));
      if (type === 11) keyIdWarn(label, digit(v, 10000));
      if (type === 13) bombWalls.add(id);
      if (isPiece(type) || wrappers.has(type) || type === 11) content = true;
    }
  }
  // Unity counts only pieces as content: a Lock / Key on the board is not.

  function queue(record, label, markContent = true) {
    if (record.ListObjects != null && !Array.isArray(record.ListObjects)) {
      errors.push(`${label}: ListObjects phải là danh sách.`);
      return [];
    }
    const items = (record.ListObjects || []).filter(item => item && typeof item === 'object');
    if (items.length !== (record.ListObjects || []).length) errors.push(`${label}: có vật chờ sai định dạng.`);
    for (const [i, item] of items.entries()) {
      const value = item.Id;
      const type = digit(value, 1);
      const where = `${label}, vật chờ ${i + 1}`;
      // Unity CheckQueued accepts a standalone Lock inside a container, with a
      // KeyId > 0 and one axis only.
      if (Number.isSafeInteger(value) && value > 0 && type === 10) {
        if (digit(value, 100) === 0) errors.push(`${where}: Lock cần KeyId > 0.`);
        const size = Math.trunc(value / 10000000);
        const w = size % 10, h = Math.trunc(size / 10) % 10;
        if (w > 1 && h > 1) errors.push(`${where}: Lock chỉ kéo một chiều (${w}×${h}).`);
        if (w > LOCK_MAX || h > LOCK_MAX) errors.push(`${where}: Lock (${w}×${h}) dài quá ${LOCK_MAX} ô.`);
        usePieceId(idOf(value, type), where);
        continue;
      }
      if (!Number.isSafeInteger(value) || value <= 0 || !(isPiece(type) || wrappers.has(type) || type === 9 || type === 11)) {
        errors.push(`${where}: phải là ếch hoặc thức ăn.`);
        continue;
      }
      usePieceId(idOf(value, type), where);
      // A queued Key / KeyFrog is a key role too: Unity's CheckQueued accepts
      // it, and it is a piece inside the container like any other.
      if (type === 9) keyIdWarn(where, digit(value, 100));
      if (type === 11) keyIdWarn(where, digit(value, 10000));
      if (markContent && type !== 9) content = true;
    }
    return items;
  }

  for (const pipe of arrays.DataObjectPipes) {
    const label = `Ống #${pipe.ID}`;
    const cell = pipes.get(pipe.ID);
    if (!cell) errors.push(`${label}: thiếu ô ống tương ứng.`);
    else {
      pipes.delete(pipe.ID);
      if (pipe.X !== cell.x || pipe.Y !== cell.y) errors.push(`${label}: X/Y khác vị trí trên bàn.`);
      if (cell.direction > 3 || pipe.Direction !== cell.direction) errors.push(`${label}: Direction không khớp.`);
      // A legacy GlassPipe cell remains glass at runtime when Type is absent.
      if (pipe.Type != null && pipe.Type !== Number(cell.type === 17)) errors.push(`${label}: Type khác loại ống trên bàn.`);
    }
    queue(pipe, label);
  }
  for (const id of pipes.keys()) errors.push(`Ống #${id}: thiếu DataObjectPipes.`);

  for (const chest of arrays.DataObjectExpandBoxes) {
    const label = `Rương #${chest.ID}`;
    if (!chests.delete(chest.ID)) errors.push(`${label}: thiếu ô rương tương ứng.`);
    queue(chest, label);
  }
  for (const id of chests.keys()) errors.push(`Rương #${id}: thiếu DataObjectExpandBoxes.`);

  const intBetween = (n, low, high) => Number.isInteger(n) && low <= n && n <= high;
  function region(obj, label) {
    const { X: x, Y: y } = obj.Position || {};
    const { X: w, Y: h } = obj.Arena || {};
    if (!intBetween(x, 0, width - 1) || !intBetween(y, 0, map.length - 1) ||
        !intBetween(w, 1, width - x) || !intBetween(h, 1, map.length - y)) {
      errors.push(`${label}: Position/Arena vượt ngoài bàn hoặc không hợp lệ.`);
      return null;
    }
    return { x, y, w, h };
  }

  for (const elevator of arrays.DataObjectElevators) {
    const label = `Thang máy #${elevator.ID}`;
    const area = region(elevator, label);
    for (const item of queue(elevator, label, false)) {
      if (area && !intBetween(item.Column, 0, area.w - 1)) {
        errors.push(`${label}: Column của quân chờ nằm ngoài sàn.`);
      }
    }
  }
  for (const curtain of arrays.DataObjectCurtains) {
    const label = `Rèm #${curtain.ID}`;
    region(curtain, label);
    if (!intBetween(curtain.RequireScore, 1, 2147483647)) errors.push(`${label}: RequireScore phải lớn hơn 0.`);
  }
  for (const box of arrays.DataObjectBigBoxes) {
    const label = `Thùng lớn #${box.ID}`;
    const area = region(box, label);
    if (!intBetween(box.Count, 1, 2147483647)) errors.push(`${label}: Count phải lớn hơn 0.`);
    if (area) {
      for (let y = area.y; y < area.y + area.h; y++) {
        for (let x = area.x; x < area.x + area.w; x++) {
          if (map[y].Values[x] !== 0) errors.push(`${label}: ô (${x}, ${y}) bên dưới phải trống.`);
        }
      }
    }
    for (const item of queue(box, label)) {
      content = true;
      if (area && (!intBetween(item.X, 0, area.w - 1) || !intBetween(item.Y, 0, area.h - 1))) {
        errors.push(`${label}: X/Y của quân chờ nằm ngoài thùng.`);
      }
    }
  }

  // WaterFlow: at most one per level, horizontal, normal frogs / foods only.
  // Direction, Speed and MultiSpacing are Unity defaults when omitted (Right,
  // 0, 0) and must be plain finite numbers when supplied. MultiSpacing <= 0
  // means "prefab default", otherwise it must be at least one cell.
  const flows = arrays.DataObjectWaterFlows;
  if (flows.length > 1) errors.push(`Level có ${flows.length} dòng chảy (DataObjectWaterFlows), Unity chỉ nhận tối đa 1.`);
  for (const [i, flow] of flows.entries()) {
    const label = `Dòng chảy #${flow.ID ?? i + 1}`;
    if (!Number.isInteger(flow.ID) || flow.ID < 1) errors.push(`${label}: ID phải là số nguyên dương.`);
    const dir = flow.Direction ?? 3;
    if (typeof dir !== 'number' || !Number.isFinite(dir) || (dir !== 2 && dir !== 3)) {
      errors.push(`${label}: Direction ${dir} phải là Left (2) hoặc Right (3) — dòng chảy chỉ chạy ngang.`);
    }
    for (const field of ['Speed', 'MultiSpacing']) {
      const n = flow[field] ?? 0;
      if (typeof n !== 'number' || !Number.isFinite(n)) errors.push(`${label}: ${field} phải là số hữu hạn.`);
    }
    const spacing = flow.MultiSpacing ?? 0;
    if (typeof spacing === 'number' && Number.isFinite(spacing) && spacing > 0 && spacing < 1) {
      errors.push(`${label}: MultiSpacing ${spacing} phải >= 1, hoặc <= 0 để dùng mặc định của prefab.`);
    }
    if (flow.ListObjects != null && !Array.isArray(flow.ListObjects)) {
      errors.push(`${label}: ListObjects phải là danh sách.`);
      continue;
    }
    const items = (flow.ListObjects || []).filter(item => item && typeof item === 'object');
    if (items.length !== (flow.ListObjects || []).length) errors.push(`${label}: có vật chờ sai định dạng.`);
    if (!items.length) errors.push(`${label}: ListObjects rỗng — cần ít nhất một ếch hoặc thức ăn.`);
    for (const [j, item] of items.entries()) {
      const value = item.Id;
      // `digit` divides by the chunk's place value: the mechanic is the 1s chunk.
      const type = digit(value, 1);
      if (!Number.isSafeInteger(value) || value <= 0 || !isPiece(type) || type === 3 || type === 4) {
        errors.push(`${label}: vật ${j + 1} phải là Frog hoặc Food thường (không ẩn, không bọc) — WaterFlowRules.`);
        continue;
      }
      if (!Number.isInteger(item.Position)) errors.push(`${label}: Position của vật ${j + 1} phải là số nguyên.`);
      usePieceId(idOf(value, type), `${label}, vật ${j + 1}`);
      content = true;
    }
  }

  // Colour names come from the editor's palette when it is loaded (export runs
  // in the page); the numbers are always printed, so this is only a label.
  const palette = typeof COLORS !== 'undefined' && Array.isArray(COLORS) ? COLORS : [];
  const colorName = (keyId) => {
    const name = palette[keyId] && palette[keyId].name;
    return name ? `${name} (${keyId})` : String(keyId);
  };
  // One Lock and one key role (Key or KeyFrog) per KeyId, counted the way Unity
  // pairs them: every board cell and every container queue.
  const pairCounts = countKeyPairs(raw);
  const pairKeyIds = [...new Set(Object.keys(pairCounts).map(slot => Number(slot.split(':')[0])))].sort((a, b) => a - b);
  for (const keyId of pairKeyIds) {
    const locks = pairCounts[`${keyId}:lock`] || 0;
    const keys = pairCounts[`${keyId}:key`] || 0;
    if (!keys) errors.push(`Ổ khóa KeyId ${keyId} (màu ${colorName(keyId)}) chưa có chìa tương ứng — cần đúng một Key hoặc KeyFrog cùng KeyId.`);
    if (!locks) errors.push(`Chìa KeyId ${keyId} (màu ${colorName(keyId)}) chưa có ổ tương ứng — cần đúng một Lock cùng KeyId.`);
    if (locks > 1) errors.push(`KeyId ${keyId} (màu ${colorName(keyId)}) đang có ${locks} Lock — mỗi màu chỉ được đúng một.`);
    if (keys > 1) errors.push(`KeyId ${keyId} (màu ${colorName(keyId)}) đang có ${keys} Key/KeyFrog — mỗi màu chỉ được đúng một.`);
  }
  for (const [i, group] of arrays.DataConnections.entries()) {
    const ids = group.ListIDObjects;
    if (!Array.isArray(ids) || new Set(ids).size < 2) errors.push(`Nhóm nối ${i + 1} cần ít nhất hai quân khác nhau.`);
    for (const id of Array.isArray(ids) ? ids : []) {
      if (!pieces.has(id)) errors.push(`Nhóm nối ${i + 1}: ID ${id} không phải quân trên bàn.`);
    }
  }
  for (const [i, group] of arrays.DataBombWalls.entries()) {
    const ids = group.ListIDObjects;
    if (!Array.isArray(ids)) { errors.push(`Nhóm tường bom ${i + 1}: thiếu ListIDObjects.`); continue; }
    for (const id of ids) if (!bombWalls.has(id)) errors.push(`Nhóm tường bom ${i + 1}: ID ${id} không phải tường bom.`);
  }
  if (!content && !arrays.DataObjectPipes.length && !arrays.DataObjectElevators.length && !arrays.DataObjectExpandBoxes.length
      && !flows.length) {
    errors.push('Level chưa có quân, ống, thang máy hoặc rương.');
  }
  return errors;
}
