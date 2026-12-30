import { useEffect, useState } from "react";
import { githubAvatarUrl } from "../githubAvatar";

export function GithubAvatar({
  username,
  size,
  className,
}: {
  username: string;
  size: number;
  className?: string;
}) {
  const src = githubAvatarUrl(username, size);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) return null;

  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      className={`shrink-0 rounded-full object-cover ${className ?? ""}`}
      onError={() => setFailed(true)}
    />
  );
}

export function UserAvatar({
  name,
  githubUsername,
  size,
  className,
  fallbackClassName,
}: {
  name: string;
  githubUsername?: string | null;
  size: number;
  className?: string;
  fallbackClassName: string;
}) {
  const src = githubAvatarUrl(githubUsername, size);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        className={`shrink-0 rounded-full object-cover ${className ?? ""}`}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span className={fallbackClassName} aria-hidden>
      {name.slice(0, 1)}
    </span>
  );
}
