export function formatGmEventName(fileName: string): string {
  const baseName = String(fileName || "").replace(/\\/g, "/").split("/").pop()?.replace(/\.gml$/i, "") || "";
  if (!baseName) return "";

  const basicNames: Record<string, string> = {
    Create_0: "Create",
    Destroy_0: "Destroy",
    CleanUp_0: "Clean Up",
    PreCreate_0: "Pre-Create",
  };
  if (basicNames[baseName]) return basicNames[baseName];

  const alarmMatch = /^Alarm_(\d{1,2})$/i.exec(baseName);
  if (alarmMatch && Number(alarmMatch[1]) >= 0 && Number(alarmMatch[1]) <= 11) {
    return `Alarm ${Number(alarmMatch[1])}`;
  }

  const stepNames: Record<string, string> = {
    Step_0: "Step",
    Step_1: "Begin Step",
    Step_2: "End Step",
  };
  if (stepNames[baseName]) return stepNames[baseName];

  const collisionMatch = /^Collision_(.+)$/i.exec(baseName);
  if (collisionMatch) return `Collision - ${collisionMatch[1]}`;

  const drawNames: Record<string, string> = {
    Draw_0: "Draw",
    Draw_64: "Draw GUI",
    Draw_65: "Window Resize",
    Draw_72: "Draw Begin",
    Draw_73: "Draw End",
    Draw_74: "Draw GUI Begin",
    Draw_75: "Draw GUI End",
    Draw_76: "Pre-Draw",
    Draw_77: "Post-Draw",
  };
  if (drawNames[baseName]) return drawNames[baseName];

  const otherMatch = /^Other_(\d+)$/i.exec(baseName);
  if (otherMatch) {
    const num = Number(otherMatch[1]);
    const otherNames: Record<number, string> = {
      0: "Outside Room",
      1: "Intersect Boundary",
      2: "Game Start",
      3: "Game End",
      4: "Room Start",
      5: "Room End",
      6: "No More Lives",
      7: "Animation End",
      8: "End Of Path",
      9: "No More Health",
      58: "Animation Update",
      59: "Animation Event",
      60: "Async - Image Loaded",
      62: "Async - HTTP",
      63: "Async - Dialog",
      66: "Async - In-App Purchase",
      67: "Async - Cloud",
      68: "Async - Networking",
      69: "Async - Steam",
      70: "Async - Social",
      71: "Async - Push Notifications",
      72: "Async - Save / Load",
      73: "Async - Audio Recording",
      74: "Async - Audio Playback",
      75: "Async - System",
      76: "Async - Broadcast Message",
    };
    if (otherNames[num]) return otherNames[num];
    if (num >= 10 && num <= 25) return `User Event ${num - 10}`;
    if (num >= 40 && num <= 47) return `Outside View ${num - 40}`;
    if (num >= 50 && num <= 57) return `Boundary View ${num - 50}`;
  }

  const mouseMatch = /^Mouse_(\d+)$/i.exec(baseName);
  if (mouseMatch) {
    const num = Number(mouseMatch[1]);
    const mouseNames: Record<number, string> = {
      0: "Left Down",
      1: "Right Down",
      2: "Middle Down",
      3: "No Button",
      4: "Left Pressed",
      5: "Right Pressed",
      6: "Middle Pressed",
      7: "Left Released",
      8: "Right Released",
      9: "Middle Released",
      10: "Mouse Enter",
      11: "Mouse Leave",
      50: "Global Left Down",
      51: "Global Right Down",
      52: "Global Middle Down",
      53: "Global Left Pressed",
      54: "Global Right Pressed",
      55: "Global Middle Pressed",
      56: "Global Left Released",
      57: "Global Right Released",
      58: "Global Middle Released",
      60: "Mouse Wheel Up",
      61: "Mouse Wheel Down",
    };
    if (mouseNames[num]) return mouseNames[num];
  }

  const keyboardMatch = /^((?:Key(?:board|Press|Release)))(?:_|$)(\d+)$/i.exec(baseName);
  if (keyboardMatch) {
    const prefixKind = keyboardMatch[1].toLowerCase();
    const prefix = prefixKind === "keyboard"
      ? "Key Down - "
      : prefixKind === "keypress"
        ? "Key Pressed - "
        : "Key Up - ";
    const code = Number(keyboardMatch[2]);
    if (code === 0) return `${prefix}No Key`;
    if (code === 1) return `${prefix}Any Key`;
    if (code === 8) return `${prefix}Backspace`;
    if (code === 9) return `${prefix}Tab`;
    if (code === 13) return `${prefix}Enter`;
    if (code === 16) return `${prefix}Shift`;
    if (code === 17) return `${prefix}Ctrl`;
    if (code === 18) return `${prefix}Alt`;
    if (code === 27) return `${prefix}Esc`;
    if (code === 32) return `${prefix}Space`;
    if (code === 37) return `${prefix}Left`;
    if (code === 38) return `${prefix}Up`;
    if (code === 39) return `${prefix}Right`;
    if (code === 40) return `${prefix}Down`;
    if (code === 46) return `${prefix}Delete`;
    if (code >= 48 && code <= 57) return `${prefix}${code - 48}`;
    if (code >= 65 && code <= 90) return `${prefix}${String.fromCharCode(code)}`;
    if (code >= 96 && code <= 105) return `${prefix}Numpad ${code - 96}`;
    if (code >= 112 && code <= 123) return `${prefix}F${code - 111}`;
    return `${prefix}Key ${code}`;
  }

  const gestureMatch = /^Gesture_(\d+)$/i.exec(baseName);
  if (gestureMatch) {
    const num = Number(gestureMatch[1]);
    const gestureNames = [
      "Tap",
      "Double Tap",
      "Drag Start",
      "Dragging",
      "Drag End",
      "Flick",
      "Pinch Start",
      "Pinch In",
      "Pinch Out",
      "Pinch End",
      "Rotate Start",
      "Rotating",
      "Rotate End",
    ];
    if (num >= 0 && num <= 12) return gestureNames[num];
    if (num >= 64 && num <= 76) return `Global ${gestureNames[num - 64]}`;
  }

  return baseName;
}

export function formatGmFileLabel(relativePath: string): string {
  const normalized = String(relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/");
  const filename = parts[parts.length - 1] || "";

  if (parts[0] === "objects" && parts.length >= 3) {
    return `${parts[1]} - ${formatGmEventName(filename)}`;
  }

  if (parts[0] === "scripts" && parts.length >= 3) {
    const scriptName = parts[1];
    const fileName = filename.replace(/\.gml$/i, "");
    return fileName === scriptName ? scriptName : `${scriptName} - ${fileName}`;
  }

  if (parts[0] === "shaders" && parts.length >= 3) {
    const shaderName = parts[1];
    const extension = filename.match(/\.(vsh|fsh)$/i)?.[1]?.toLowerCase();
    return extension ? `${shaderName} - ${extension}` : normalized.replace(/\.vsh$/i, "").replace(/\.fsh$/i, "");
  }

  return filename.replace(/\.gml$/i, "");
}
