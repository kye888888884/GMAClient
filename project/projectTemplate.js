import { randomUUID } from "node:crypto";

// GameMaker 2024.13.1.193, resourceVersion 2.0. Keep the IDE's serialized key order.
export function projectTemplate(name) {
  const room = { name: "Room1", path: "rooms/Room1/Room1.yy" };
  const folders = ["Animation Curves","Extensions","Fonts","Notes","Objects","Paths","Rooms","Scripts","Sequences","Shaders","Sounds","Sprites","Tile Sets","Timelines","Particles"].map(name => ({
    "$GMFolder": "", "%Name": name, folderPath: "folders/" + name + ".yy", name,
    resourceType: "GMFolder", resourceVersion: "2.0"
  }));
  const project = {
    "$GMProject": "v1",
    "%Name": name,
    "AudioGroups": [
      {
        "$GMAudioGroup": "",
        "%Name": "audiogroup_default",
        "name": "audiogroup_default",
        "resourceType": "GMAudioGroup",
        "resourceVersion": "2.0",
        "targets": -1
      }
    ],
    "configs": {
      "children": [],
      "name": "Default"
    },
    "defaultScriptType": 1,
    "Folders": folders,
    "ForcedPrefabProjectReferences": [],
    "IncludedFiles": [],
    "isEcma": false,
    "LibraryEmitters": [],
    "MetaData": {
      "IDEVersion": "2024.13.1.193"
    },
    "name": name,
    "resources": [
      {
        "id": room
      }
    ],
    "resourceType": "GMProject",
    "resourceVersion": "2.0",
    "RoomOrderNodes": [
      {
        "roomId": room
      }
    ],
    "templateType": null,
    "TextureGroups": [
      {
        "$GMTextureGroup": "",
        "%Name": "Default",
        "autocrop": true,
        "border": 2,
        "compressFormat": "bz2",
        "customOptions": "",
        "directory": "",
        "groupParent": null,
        "isScaled": true,
        "loadType": "default",
        "mipsToGenerate": 0,
        "name": "Default",
        "resourceType": "GMTextureGroup",
        "resourceVersion": "2.0",
        "targets": -1
      }
    ]
  };
  const main = {
    "$GMMainOptions": "v3",
    "%Name": "Main",
    "name": "Main",
    "option_audio_error_behaviour": true,
    "option_author": "",
    "option_collision_compatibility": false,
    "option_copy_on_write_enabled": true,
    "option_draw_colour": 4294967295,
    "option_gameguid": randomUUID(),
    "option_gameid": "",
    "option_game_speed": 60,
    "option_legacy_json_parsing": false,
    "option_legacy_number_conversion": false,
    "option_legacy_other_behaviour": false,
    "option_mips_for_3d_textures": false,
    "option_remove_unused_assets": false,
    "option_sci_usesci": false,
    "option_spine_licence": false,
    "option_steam_app_id": "0",
    "option_template_description": null,
    "option_template_icon": "${base_options_dir}/main/template_icon.png",
    "option_template_image": "${base_options_dir}/main/template_image.png",
    "option_window_colour": 255,
    "resourceType": "GMMainOptions",
    "resourceVersion": "2.0"
  };
  const windows = {
    "$GMWindowsOptions": "",
    "%Name": "Windows",
    "name": "Windows",
    "option_windows_allow_fullscreen_switching": true,
    "option_windows_borderless": false,
    "option_windows_company_info": "",
    "option_windows_copyright_info": "",
    "option_windows_copy_exe_to_dest": false,
    "option_windows_description_info": "",
    "option_windows_disable_sandbox": false,
    "option_windows_display_cursor": true,
    "option_windows_display_name": name,
    "option_windows_enable_steam": false,
    "option_windows_executable_name": name,
    "option_windows_icon": "${base_options_dir}/windows/icons/icon.ico",
    "option_windows_installer_finished": "${base_options_dir}/windows/installer/finished.bmp",
    "option_windows_installer_header": "${base_options_dir}/windows/installer/header.bmp",
    "option_windows_interpolate_pixels": false,
    "option_windows_license": "${base_options_dir}/windows/installer/license.txt",
    "option_windows_nsis_file": "${base_options_dir}/windows/installer/nsis_script.nsi",
    "option_windows_product_info": "",
    "option_windows_resize_window": true,
    "option_windows_save_location": 0,
    "option_windows_scale": 0,
    "option_windows_sleep_margin": 1,
    "option_windows_splash_screen": "${base_options_dir}/windows/splash/splash.png",
    "option_windows_start_fullscreen": false,
    "option_windows_steam_use_alternative_launcher": false,
    "option_windows_texture_page": "2048x2048",
    "option_windows_use_splash": false,
    "option_windows_version": "1.0.0.0",
    "option_windows_vsync": false,
    "resourceType": "GMWindowsOptions",
    "resourceVersion": "2.0"
  };
  const order = {
    FolderOrderSettings: folders.map(({ name, folderPath: path }, order) => ({ name, order, path })),
    ResourceOrderSettings: [{ name: room.name, order: 0, path: room.path }]
  };
  return { project, order, main, windows, room: emptyRoom(room.name, { name: "Rooms", path: "folders/Rooms.yy" },
    { Width: 1366, Height: 768, persistent: false }) };
}

export function emptyRoom(name, parent, settings, resourceVersion = "2.0") {
  return {
    "$GMRoom": "v1",
    "%Name": name,
    creationCodeFile: "",
    inheritCode: false,
    inheritCreationOrder: false,
    inheritLayers: false,
    instanceCreationOrder: [],
    isDnd: false,
    layers: [
      {
        "$GMRInstanceLayer": "",
        "%Name": "Instances",
        depth: 0,
        effectEnabled: true,
        effectType: null,
        gridX: 32,
        gridY: 32,
        hierarchyFrozen: false,
        inheritLayerDepth: false,
        inheritLayerSettings: false,
        inheritSubLayers: true,
        inheritVisibility: true,
        instances: [],
        layers: [],
        name: "Instances",
        properties: [],
        resourceType: "GMRInstanceLayer",
        resourceVersion: "2.0",
        userdefinedDepth: false,
        visible: true
      },
      {
        "$GMRBackgroundLayer": "",
        "%Name": "Background",
        animationFPS: 15,
        animationSpeedType: 0,
        colour: 4278190080,
        depth: 100,
        effectEnabled: true,
        effectType: null,
        gridX: 32,
        gridY: 32,
        hierarchyFrozen: false,
        hspeed: 0,
        htiled: false,
        inheritLayerDepth: false,
        inheritLayerSettings: false,
        inheritSubLayers: true,
        inheritVisibility: true,
        layers: [],
        name: "Background",
        properties: [],
        resourceType: "GMRBackgroundLayer",
        resourceVersion: "2.0",
        spriteId: null,
        stretch: false,
        userdefinedAnimFPS: false,
        userdefinedDepth: false,
        visible: true,
        vspeed: 0,
        vtiled: false,
        x: 0,
        y: 0
      }
    ],
    name,
    parent,
    parentRoom: null,
    physicsSettings: {
      inheritPhysicsSettings: false,
      PhysicsWorld: false,
      PhysicsWorldGravityX: 0,
      PhysicsWorldGravityY: 10,
      PhysicsWorldPixToMetres: 0.1
    },
    resourceType: "GMRoom",
    resourceVersion: resourceVersion,
    roomSettings: {
      Height: settings.Height,
      inheritRoomSettings: false,
      persistent: settings.persistent,
      Width: settings.Width
    },
    sequenceId: null,
    views: Array.from({ length: 8 }, () => ({
      hborder: 32,
      hport: 768,
      hspeed: -1,
      hview: 768,
      inherit: false,
      objectId: null,
      vborder: 32,
      visible: false,
      vspeed: -1,
      wport: 1024,
      wview: 1024,
      xport: 0,
      xview: 0,
      yport: 0,
      yview: 0
    })),
    viewSettings: {
      clearDisplayBuffer: true,
      clearViewBackground: true,
      enableViews: false,
      inheritViewSettings: false
    },
    volume: 1
  };
}
