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
  const wrappers = new Set([7, 8, 10]);
  const isPiece = type => type >= 1 && type <= 4;
  const idOf = (value, type) => {
    const scale = wrappers.has(type) ? 100000000 : type === 11 ? 1000000 : [12, 14].includes(type) ? 100 : 10000;
    return Math.trunc(value / scale) % 1000;
  };
  const known = new Set();
  const pieces = new Set();
  const keys = new Set();
  const locks = new Set();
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
      if (!isPiece(type) && !wrappers.has(type) && ![9, 11, 13, 14].includes(type)) {
        errors.push(`${label}: mechanic ${type} không hợp lệ trong DataMapTanks.`);
        continue;
      }
      usePieceId(id, label);
      if (isPiece(type)) pieces.add(id);
      if (wrappers.has(type)) {
        if (!isPiece(digit(v, 10000))) errors.push(`${label}: vật bên trong phải là ếch hoặc thức ăn.`);
        if (digit(v, 1000000) === 0) errors.push(`${label}: số lượt, số lớp hoặc KeyId phải lớn hơn 0.`);
      }
      if (type === 9 || type === 11) keys.add(digit(v, type === 9 ? 100 : 10000));
      if (type === 10) locks.add(digit(v, 1000000));
      if (type === 13) bombWalls.add(id);
      if (isPiece(type) || wrappers.has(type) || type === 11) content = true;
    }
  }

  function queue(record, label) {
    if (record.ListObjects != null && !Array.isArray(record.ListObjects)) {
      errors.push(`${label}: ListObjects phải là danh sách.`);
      return [];
    }
    const items = (record.ListObjects || []).filter(item => item && typeof item === 'object');
    if (items.length !== (record.ListObjects || []).length) errors.push(`${label}: có vật chờ sai định dạng.`);
    for (const [i, item] of items.entries()) {
      const value = item.Id;
      const type = digit(value, 1);
      if (!Number.isSafeInteger(value) || value <= 0 || !(isPiece(type) || wrappers.has(type) || type === 11)) {
        errors.push(`${label}: vật chờ ${i + 1} phải là ếch hoặc thức ăn.`);
        continue;
      }
      usePieceId(idOf(value, type), `${label}, vật chờ ${i + 1}`);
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
    for (const item of queue(elevator, label)) {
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

  for (const id of keys) if (!locks.has(id)) errors.push(`Chìa KeyId ${id} chưa có ổ tương ứng.`);
  for (const id of locks) if (!keys.has(id)) errors.push(`Ổ khóa KeyId ${id} chưa có chìa tương ứng.`);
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
