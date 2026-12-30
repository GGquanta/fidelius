import { useEffect, useState } from "react";
import { githubAvatarSrcSet, githubAvatarUrl } from "../githubAvatar";

function AvatarImage({
  username,
  size,
  className,
  onError,
}: {
  username: string;
  size: number;
  className?: string;
  onError: () => void;
}) {
  const src = githubAvatarUrl(username, size);
  const srcSet = githubAvatarSrcSet(username, size);
  if (!src) return null;

  return (
    <img
      src={src}
      srcSet={srcSet}
      alt=""
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      className={`shrink-0 rounded-full object-cover ${className ?? ""}`}
      onError={onError}
    />
  );
}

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

  return <AvatarImage username={username} size={size} className={className} onError={() => setFailed(true)} />;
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

  if (src && !failed && githubUsername) {
    return (
      <AvatarImage
        username={githubUsername}
        size={size}
        className={className}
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
