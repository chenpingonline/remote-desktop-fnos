(() => {
  function applyTheme(theme) {
    if (theme === "dark" || theme === "light") {
      document.documentElement.dataset.theme = theme;
    }
  }

  applyTheme(new URLSearchParams(window.location.search).get("theme"));
  window.addEventListener("message", (event) => {
    if (event.source === window.parent && event.origin === window.location.origin &&
        event.data?.type === "relay-manual-theme") {
      applyTheme(event.data.theme);
    }
  });

  const chapters = Array.from(document.querySelectorAll('.contents a[href^="#"]'), (link) => ({
    link,
    section: document.getElementById(link.hash.slice(1)),
  })).filter(({ section }) => section);
  let activeLink = document.querySelector(".contents a[aria-current]");

  function selectChapter(chapter) {
    if (!chapter || activeLink === chapter.link) return;

    activeLink?.removeAttribute("aria-current");
    activeLink = chapter.link;
    activeLink.setAttribute("aria-current", "location");
  }

  function syncFromScroll() {
    const { scrollTop, scrollHeight, clientHeight } = document.documentElement;
    if (scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 1) {
      selectChapter(chapters.at(-1));
      return;
    }

    const readingLine = Math.min(96, clientHeight * 0.2);
    let current = chapters[0];
    for (const chapter of chapters) {
      if (chapter.section.getBoundingClientRect().top > readingLine) break;
      current = chapter;
    }
    selectChapter(current);
  }

  function syncFromHash() {
    const current = chapters.find(({ link }) => link.hash === window.location.hash);
    if (current) {
      selectChapter(current);
    } else {
      syncFromScroll();
    }
  }

  chapters.forEach((chapter) => {
    chapter.link.addEventListener("click", () => selectChapter(chapter));
  });
  window.addEventListener("hashchange", syncFromHash);
  window.addEventListener("scroll", syncFromScroll, { passive: true });
  window.addEventListener("resize", syncFromScroll);
  syncFromHash();

  document.querySelectorAll(".community-copy[data-copy]").forEach((button) => {
    let resetTimer = 0;
    const defaultLabel = button.textContent || "复制群号";
    button.addEventListener("click", async () => {
      const text = button.getAttribute("data-copy") || "";
      if (!text) return;
      let copied = false;
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        const helper = document.createElement("textarea");
        helper.value = text;
        helper.setAttribute("readonly", "");
        helper.style.position = "fixed";
        helper.style.opacity = "0";
        document.body.appendChild(helper);
        helper.select();
        copied = document.execCommand("copy");
        helper.remove();
      }
      if (!copied) return;
      button.textContent = "已复制";
      button.classList.add("is-copied");
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        button.textContent = defaultLabel;
        button.classList.remove("is-copied");
      }, 1800);
    });
  });
})();
