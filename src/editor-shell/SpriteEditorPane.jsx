import { useCallback, useContext, useState } from "react";
import SpriteEditorWindow from "../components/SpriteEditorWindow";
import { centralUrl } from "../auth/remote";
import { initialAssetUrl } from "../utils/assetUrl";
import { SpriteSession } from "./ResourceEditorContext";
import "./resourcePane.css";

export default function SpriteEditorPane(props) {
  const session = useContext(SpriteSession);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  // Studio does not mount App's settings form.
  const baseUrl = session.baseUrl ?? initialAssetUrl(localStorage.getItem("gm_asset_serverUrl"), centralUrl);
  const apiKey = session.apiKey ?? localStorage.getItem("gm_asset_apiKey") ?? "";
  return <SpriteEditorWindow key={revision} {...props} {...session} baseUrl={baseUrl} apiKey={apiKey} reload={reload}/>;
}
