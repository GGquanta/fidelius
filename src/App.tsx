import type { ReactNode } from "react";
import { createBrowserRouter, Navigate, Outlet, RouterProvider } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { DashboardPage } from "./pages/Dashboard";
import { EnrollPage, GatePage, SessionExpiredPage, SessionLoading } from "./pages/Gate";
import { RecordDetailPage } from "./pages/RecordDetail";
import { RecordFormPage } from "./pages/RecordForm";
import { GithubBindPage } from "./pages/GithubBind";
import { UsersPage } from "./pages/Users";
import { VaultPage } from "./pages/Vault";
import { SessionProvider, useSession } from "./session";
import { SettingsProvider } from "./settings-context";
import { ToastHost } from "./ui";

function UsersGate() {
  const { user } = useSession();
  return user?.role === "admin" ? <UsersPage /> : <Navigate to="/" replace />;
}

function SessionGate({ children }: { children: ReactNode }) {
  const { code, user, error, loginEmail, loginMethod } = useSession();

  if (code === "loading") {
    return <SessionLoading />;
  }
  if (code === "unauthenticated") {
    return <SessionExpiredPage />;
  }
  if (error) {
    return <GatePage title="无法连接" body={error} />;
  }
  if (code === "not_provisioned") {
    return (
      <GatePage
        title="账号尚未开通"
        body={
          loginMethod === "github"
            ? `${loginEmail ? `当前 GitHub 登录邮箱是 ${loginEmail}。` : ""}请先用 Access 邮箱登录，再到个人资料绑定 GitHub。`
            : loginEmail
              ? `当前登录邮箱是 ${loginEmail}。请联系管理员按 Access 邮箱开通。`
              : "请联系管理员开通账号。"
        }
      />
    );
  }
  if (code === "disabled") {
    return <GatePage title="账号已停用" body="如需恢复访问，请联系管理员。" />;
  }
  if (user?.status === "pending_enroll") {
    return <EnrollPage />;
  }

  return children;
}

function Shell() {
  return (
    <SessionGate>
      <AppShell>
        <Outlet />
      </AppShell>
    </SessionGate>
  );
}

function GithubBindRoute() {
  const { code, error } = useSession();

  if (code === "loading") {
    return <SessionLoading />;
  }
  if (code === "unauthenticated") {
    return <SessionExpiredPage />;
  }
  if (error) {
    return <GatePage title="无法连接" body={error} />;
  }

  return <GithubBindPage />;
}

function Root() {
  return (
    <SettingsProvider>
      <ToastHost>
        <SessionProvider>
          <Outlet />
        </SessionProvider>
      </ToastHost>
    </SettingsProvider>
  );
}

const router = createBrowserRouter([
  {
    path: "/",
    element: <Root />,
    children: [
      { path: "github-bind", element: <GithubBindRoute /> },
      {
        element: <Shell />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: "vault", element: <VaultPage /> },
          { path: "new", element: <RecordFormPage /> },
          { path: "records/:id", element: <RecordDetailPage /> },
          { path: "records/:id/edit", element: <RecordFormPage /> },
          { path: "users", element: <UsersGate /> },
          { path: "*", element: <Navigate to="/" replace /> },
        ],
      },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
