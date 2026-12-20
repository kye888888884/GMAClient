import {decodeTileValue,normalizeTileValue,tileIndexToSource} from "../../utils/tileIndex";

// Both views draw the same background and tile data. The floor uses room coordinates.
export function drawFloorLayer(ctx, layer, {width, height, topLeft, roomWidth, roomHeight, view,
  worldToScreen,screenToWorld,cssWidth,cssHeight,tileSetItems,getSpriteImage,abgrToCss}) {
  if (layer.resourceType === "GMRBackgroundLayer") {
    ctx.fillStyle = abgrToCss(layer.colour ?? 4278190080);
    ctx.fillRect(topLeft.x, topLeft.y, roomWidth, roomHeight);
    if (layer.spriteId?.name) {
      const spriteName = layer.spriteId.name;

      const image = getSpriteImage(spriteName, 0);
      if (image.complete && image.naturalWidth > 0) {
        if (layer.stretch) {
          ctx.drawImage(image, topLeft.x, topLeft.y, roomWidth, roomHeight);
        } else if (layer.htiled || layer.vtiled) {
          const patternCanvas = document.createElement("canvas");
          patternCanvas.width = image.naturalWidth;
          patternCanvas.height = image.naturalHeight;
          const patternCtx = patternCanvas.getContext("2d");
          patternCtx.imageSmoothingEnabled = false;
          patternCtx.drawImage(image, 0, 0);
          const pattern = ctx.createPattern(patternCanvas, "repeat");
          ctx.save();
          ctx.translate(topLeft.x, topLeft.y);
          ctx.scale(view.zoom, view.zoom);
          ctx.fillStyle = pattern;
          ctx.fillRect(0, 0, width, height);
          ctx.restore();
        } else {
          ctx.drawImage(image, topLeft.x, topLeft.y, image.naturalWidth * view.zoom, image.naturalHeight * view.zoom);
        }
      }
    }
  }
  if (layer.resourceType === "GMRTileLayer" && layer.visible !== false) {
    const tileSet = tileSetItems.find((item) => item.name === layer.tilesetId?.name);
    const spriteName = tileSet?.spriteId?.name;
    if (tileSet && spriteName) {
      const image = getSpriteImage(spriteName, 0);
      if (image?.complete && image.naturalWidth > 0) {
        const tileWidth = Math.max(1, Number(tileSet.tileWidth) || 32);
        const tileHeight = Math.max(1, Number(tileSet.tileHeight) || 32);
        const tileXOff = Number(tileSet.tilexoff) || 0;
        const tileYOff = Number(tileSet.tileyoff) || 0;
        const tileHSep = Number(tileSet.tilehsep) || 0;
        const tileVSep = Number(tileSet.tilevsep) || 0;
        const mapWidth = Math.max(0, Math.floor(Number(layer.tiles?.width) || 0));
        const mapHeight = Math.max(0, Math.floor(Number(layer.tiles?.height) || 0));
        const data = Array.isArray(layer.tiles?.data) ? layer.tiles.data : [];
        const layerX = (Number(layer.x)||0);
        const layerY = (Number(layer.y)||0);
        const visibleMin = screenToWorld(0, 0);
        const visibleMax = screenToWorld(cssWidth, cssHeight);
        const startCol = Math.max(0, Math.floor((visibleMin.x - layerX) / tileWidth) - 1);
        const endCol = Math.min(mapWidth - 1, Math.ceil((visibleMax.x - layerX) / tileWidth) + 1);
        const startRow = Math.max(0, Math.floor((visibleMin.y - layerY) / tileHeight) - 1);
        const endRow = Math.min(mapHeight - 1, Math.ceil((visibleMax.y - layerY) / tileHeight) + 1);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        for (let row = startRow; row <= endRow; row += 1) {
          for (let col = startCol; col <= endCol; col += 1) {
            const value = normalizeTileValue(data[row * mapWidth + col]);
            const tileIndex = decodeTileValue(value).index;
            if (tileIndex <= 0) continue;
            const source = tileIndexToSource(tileIndex, tileSet, image.naturalWidth, image.naturalHeight);
            if (!source) continue;
            const sourceX = source.sx;
            const sourceY = source.sy;
            if (sourceX < 0 || sourceY < 0
              || sourceX + tileWidth > image.naturalWidth
              || sourceY + tileHeight > image.naturalHeight) continue;
            const worldX = layerX + col * tileWidth;
            const worldY = layerY + row * tileHeight;
            const screen = worldToScreen(worldX + tileWidth / 2, worldY + tileHeight / 2);
            const decoded = decodeTileValue(value);
            ctx.save();
            ctx.translate(screen.x, screen.y);
            if (decoded.rotate) ctx.rotate(Math.PI / 2);
            ctx.scale(decoded.mirror ? -1 : 1, decoded.flip ? -1 : 1);
            ctx.drawImage(
              image,
              sourceX,
              sourceY,
              tileWidth,
              tileHeight,
              -tileWidth * view.zoom / 2,
              -tileHeight * view.zoom / 2,
              tileWidth * view.zoom,
              tileHeight * view.zoom
            );
            ctx.restore();
          }
        }
        ctx.restore();
      }
    }
  }
}
