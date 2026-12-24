import React, { useRef } from "react";
import { useStore } from "@app/store.js";
import {
  Conversation,
  ConversationHeaderContent,
  HeaderContextButtons,
  HeaderPanelButtons,
} from "@modules/conversations";
import { NavViews } from "@modules/projects-navigation";
import {
  LazyRightPanel,
  LazyRightPanelHeader,
} from "../../shared/lazy-panels.jsx";
import WinMenuBar from "./WinMenuBar.jsx";
import WinWindowControls from "./WinWindowControls.jsx";
import { IconButton } from "@app/components/ui.jsx";
import {
  IconHeaderBack,
  IconHeaderForward,
  IconHeaderSidebar,
  LucideIcon,
} from "@app/components/icons.jsx";
import { bindingFor } from "@modules/shortcuts";
import {
  AgentLight,
  BottomPanel,
  CollapsedSidebar,
  HeaderNewChatButton,
  PluginsHeaderTabs,
  NavHeaderActions,
  RightPanelDragHandle,
  SidebarColumn,
  rightPanelResponsiveStyle,
} from "../../shared/parts.jsx";
import "./styles.css";

export default function DesktopShell({ overlays }) {
  const ui = useStore((state) => state.ui);
  const rightVisible = ui.navView === "chats" && ui.rightOpen;
  const rightPanelRef = useRef(null);
  return (
    <div className="app-shell-root win-shell desktop-shell-windows relative h-full w-full overflow-hidden">
      <div className="flex h-full w-full">
        <SidebarColumn />
        <div data-agent-surface="" className="z-0 mt-(--window-header-height) ml-2 flex min-w-0 flex-1 overflow-hidden rounded-l-(--window-panel-radius) border-t border-l border-(--border-light) bg-(--surface)">
          <div className="flex min-w-[22.5rem] flex-1 flex-col">
            <div className={`flex h-[2.875rem] shrink-0 items-center gap-1 pr-2 ${ui.sidebarOpen ? "pl-3" : "pl-0"}`}>
              {!ui.sidebarOpen && (
                <HeaderNewChatButton
                  IconButtonComponent={IconButton}
                  icon={<LucideIcon name="SquarePen" size={16} />}
                />
              )}
              {ui.navView === "chats" ? (
                <>
                  <div className="min-w-0 flex-1">
                    <ConversationHeaderContent />
                  </div>
                  <HeaderContextButtons />
                  {!ui.rightOpen && <HeaderPanelButtons />}
                </>
              ) : (
                <>
                  {ui.navView === "plugins" && <PluginsHeaderTabs />}
                  <div className="flex-1" />
                  <NavHeaderActions view={ui.navView} />
                </>
              )}
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              {ui.navView === "chats" ? <Conversation /> : <NavViews />}
            </div>
            {ui.bottomOpen && (
              <div className="slide-in-up h-[17.5rem] shrink-0 border-t border-(--border-light)">
                <BottomPanel />
              </div>
            )}
          </div>
          {rightVisible && (
            <>
              {!ui.rightExpanded && <RightPanelDragHandle panelRefs={[rightPanelRef]} />}
              <div
                ref={rightPanelRef}
                data-agent-surface=""
                className="right-panel-frame slide-in-right flex min-w-0 flex-col border-l border-(--border-light) bg-(--surface)"
                data-expanded={ui.rightExpanded ? "true" : "false"}
                style={rightPanelResponsiveStyle(ui.rightPanelRatio)}
              >
                <div className="flex h-[2.875rem] shrink-0 items-center pl-2">
                  <div className="h-full min-w-0 flex-1">
                    <React.Suspense fallback={null}>
                      <LazyRightPanelHeader />
                    </React.Suspense>
                  </div>
                  <HeaderPanelButtons />
                  <div className="w-2 shrink-0" />
                </div>
                <div className="min-h-0 flex-1">
                  <React.Suspense fallback={null}>
                    <LazyRightPanel />
                  </React.Suspense>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <WindowsHeader />
      {!ui.settingsOpen && <CollapsedSidebar header={<WindowsPeekHeader />} />}
      {overlays}
    </div>
  );
}

function NavigationButtons() {
  const navBack = useStore((state) => state.navBack);
  const navForward = useStore((state) => state.navFwd);
  const goBack = useStore((state) => state.goBack);
  const goForward = useStore((state) => state.goForward);
  return (
    <>
      <IconButton
        icon={<IconHeaderBack />}
        size={16}
        title={`Back (${bindingFor("back")})`}
        className="!rounded-[0.78125rem] !text-(--fg-tertiary)"
        disabled={!navBack.length}
        onClick={goBack}
      />
      <IconButton
        icon={<IconHeaderForward />}
        size={16}
        title={`Forward (${bindingFor("forward")})`}
        className="!rounded-[0.78125rem] !text-(--fg-tertiary)"
        disabled={!navForward.length}
        onClick={goForward}
      />
    </>
  );
}

function WindowsHeader() {
  const ui = useStore((state) => state.ui);
  const setUi = useStore((state) => state.setUi);
  return (
    <div className="app-drag absolute inset-x-0 top-0 z-40 flex h-(--window-header-height) items-center gap-1 pl-3">
      <AgentLight bar />
      {!ui.settingsOpen && (
        <>
          <IconButton
            icon={<IconHeaderSidebar />}
            size={16}
            title={`Toggle sidebar (${bindingFor("toggleSidebar")})`}
            onClick={() => setUi({ sidebarOpen: !ui.sidebarOpen })}
          />
          <NavigationButtons />
        </>
      )}
      <WinMenuBar />
      <div className="flex-1" />
      <WinWindowControls />
    </div>
  );
}
function WindowsPeekHeader() {
  const setUi = useStore((state) => state.setUi);
  return (
    <div className="app-drag absolute inset-x-0 top-0 z-10 flex h-[2.875rem] items-center gap-1.5 pl-3">
      <IconButton
        icon={<IconHeaderSidebar />}
        size={16}
        title={`Show sidebar (${bindingFor("toggleSidebar")})`}
        onClick={() => setUi({ sidebarOpen: true, sidebarPeek: false })}
      />
      <NavigationButtons />
    </div>
  );
}
