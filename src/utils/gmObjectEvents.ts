export type GmObjectEvent = {
  eventType: number;
  eventNum: number;
  collisionObjectName?: string;
};

export type MappedGmObjectEvent = {
  fileName: string;
  label: string;
  category: string;
};

const mouseNames: Record<number, string> = {
  0: "Left Down", 1: "Right Down", 2: "Middle Down", 3: "No Button",
  4: "Left Pressed", 5: "Right Pressed", 6: "Middle Pressed",
  7: "Left Released", 8: "Right Released", 9: "Middle Released",
  10: "Mouse Enter", 11: "Mouse Leave",
  50: "Global Left Down", 51: "Global Right Down", 52: "Global Middle Down",
  53: "Global Left Pressed", 54: "Global Right Pressed", 55: "Global Middle Pressed",
  56: "Global Left Released", 57: "Global Right Released", 58: "Global Middle Released",
  60: "Mouse Wheel Up", 61: "Mouse Wheel Down"
};

const otherNames: Record<number, string> = {
  0: "Outside Room", 1: "Intersect Boundary", 2: "Game Start", 3: "Game End",
  4: "Room Start", 5: "Room End", 6: "No More Lives", 7: "Animation End",
  8: "End Of Path", 9: "No More Health", 58: "Animation Update", 59: "Animation Event",
  60: "Async - Image Loaded", 62: "Async - HTTP", 63: "Async - Dialog",
  66: "Async - In-App Purchase", 67: "Async - Cloud", 68: "Async - Networking",
  69: "Async - Steam", 70: "Async - Social", 71: "Async - Push Notifications",
  72: "Async - Save / Load", 73: "Async - Audio Recording",
  74: "Async - Audio Playback", 75: "Async - System", 76: "Async - Broadcast Message"
};

export function mapGmObjectEvent(event: GmObjectEvent): MappedGmObjectEvent {
  const type = Number(event.eventType);
  const num = Number(event.eventNum);
  if (type === 0) return { fileName: "Create_0.gml", label: "Create", category: "Create" };
  if (type === 1) return { fileName: "Destroy_0.gml", label: "Destroy", category: "Destroy" };
  if (type === 12) return { fileName: "CleanUp_0.gml", label: "Clean Up", category: "Clean Up" };
  if (type === 2 && num >= 0 && num <= 11) return { fileName: `Alarm_${num}.gml`, label: `Alarm ${num}`, category: "Alarm" };
  if (type === 3 && num >= 0 && num <= 2) {
    const labels = ["Step", "Begin Step", "End Step"];
    return { fileName: `Step_${num}.gml`, label: labels[num], category: "Step" };
  }
  if (type === 4 && event.collisionObjectName) {
    return { fileName: `Collision_${event.collisionObjectName}.gml`, label: `Collision - ${event.collisionObjectName}`, category: "Collision" };
  }
  if (type === 5 || type === 9 || type === 10) {
    const prefix = type === 5 ? "Keyboard" : type === 9 ? "KeyPress" : "KeyRelease";
    const category = type === 5 ? "Key Down" : type === 9 ? "Key Press" : "Key Release";
    return { fileName: `${prefix}_${num}.gml`, label: `${category} ${num}`, category };
  }
  if (type === 6) return { fileName: `Mouse_${num}.gml`, label: mouseNames[num] || `Mouse ${num}`, category: "Mouse" };
  if (type === 7) {
    let label = otherNames[num];
    if (!label && num >= 10 && num <= 25) label = `User Event ${num - 10}`;
    if (!label && num >= 40 && num <= 47) label = `Outside View ${num - 40}`;
    if (!label && num >= 50 && num <= 57) label = `Boundary View ${num - 50}`;
    return { fileName: `Other_${num}.gml`, label: label || `Other ${num}`, category: "Other" };
  }
  if (type === 8) {
    const names: Record<number, string> = {
      0: "Draw", 64: "Draw GUI", 72: "Draw Begin", 73: "Draw End",
      74: "Draw GUI Begin", 75: "Draw GUI End", 76: "Pre-Draw", 77: "Post-Draw"
    };
    return { fileName: `Draw_${num}.gml`, label: names[num] || `Draw ${num}`, category: "Draw" };
  }
  return { fileName: `Event_${type}_${num}.gml`, label: `Event ${type}/${num}`, category: "Other" };
}

export function sortObjectEvents<T extends GmObjectEvent>(events: T[]): T[] {
  const categoryRank: Record<number, number> = {
    0: 1, 1: 2, 12: 3, 3: 4, 2: 5, 8: 6, 4: 7,
    5: 8, 9: 9, 10: 10, 6: 11, 7: 12
  };
  const drawRank: Record<number, number> = {
    0: 0, 72: 1, 73: 2, 64: 3, 74: 4, 75: 5, 76: 6, 77: 7
  };

  return [...(Array.isArray(events) ? events : [])].sort((left, right) => {
    const leftType = Number(left.eventType);
    const rightType = Number(right.eventType);
    const leftRank = Object.hasOwn(categoryRank, leftType) ? categoryRank[leftType] : 100 + leftType;
    const rightRank = Object.hasOwn(categoryRank, rightType) ? categoryRank[rightType] : 100 + rightType;
    if (leftRank !== rightRank) return leftRank - rightRank;

    const leftNum = Number(left.eventNum);
    const rightNum = Number(right.eventNum);
    if (leftType === 8) {
      const leftDraw = Object.hasOwn(drawRank, leftNum) ? drawRank[leftNum] : 8;
      const rightDraw = Object.hasOwn(drawRank, rightNum) ? drawRank[rightNum] : 8;
      if (leftDraw !== rightDraw) return leftDraw - rightDraw;
      if (leftDraw === 8 && leftNum !== rightNum) return leftNum - rightNum;
      return 0;
    }
    if (leftType === 4) {
      const nameOrder = String(left.collisionObjectName || "").localeCompare(
        String(right.collisionObjectName || ""),
        undefined,
        { numeric: true, sensitivity: "base" }
      );
      if (nameOrder !== 0) return nameOrder;
    }
    return leftNum - rightNum;
  });
}
