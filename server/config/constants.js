module.exports = {
  ROLES: {
    USER: "user",
    ADMIN: "admin",
  },

  DOWNLOAD_STATUS: {
    ANALYZED: "analyzed",
  },

  SUPPORTED_PLATFORMS: {
    YOUTUBE: {
      name: "YouTube",
      patterns: [
        /^(https?:\/\/)?(www\.)?youtube\.com\/watch\?v=[\w-]+/,
        /^(https?:\/\/)?(www\.)?youtube\.com\/shorts\/[\w-]+/,
        /^(https?:\/\/)?youtu\.be\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?youtube\.com\/embed\/[\w-]+/,
        /^(https?:\/\/)?m\.youtube\.com\/watch\?v=[\w-]+/,
        /^(https?:\/\/)?m\.youtube\.com\/shorts\/[\w-]+/,
        /^(https?:\/\/)?music\.youtube\.com\/watch\?v=[\w-]+/,
        /^(https?:\/\/)?(www\.)?youtube\.com\/v\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?youtube\.com\/live\/[\w-]+/,
        /^(https?:\/\/)?tv\.youtube\.com\/watch\?v=[\w-]+/,
      ],
    },
    INSTAGRAM: {
      name: "Instagram",
      patterns: [
        /^(https?:\/\/)?(www\.)?instagram\.com\/(p|reel|tv)\/[\w-]+/,
      ],
    },
    TWITTER: {
      name: "Twitter",
      patterns: [
        /^(https?:\/\/)?(www\.)?(twitter|x)\.com\/\w+\/status\/\d+/,
      ],
    },
    FACEBOOK: {
      name: "Facebook",
      patterns: [
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/.*\/videos\/\d+/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/.*\/reel\/\d+/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/watch\/?(\?v=\d+)?/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/share\/[vrs]\/[\w-]+/,
        /^(https?:\/\/)?fb\.watch\/[\w-]+/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/reel\/\d+/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/.*\/photo\//,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/photo\//,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/photo\.php/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/video\.php/,  // Added for video.php URLs
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?facebook\.com\/share\/p\/[\w-]+/,
      ],
    },
    PINTEREST: {
      name: "Pinterest",
      patterns: [
        /^(https?:\/\/)?(www\.)?pinterest\.com\/pin\/\d+/,
        /^(https?:\/\/)?pin\.it\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?pinterest\.com\/.*\/video\/[\w-]+/,
      ],
    },
    REDDIT: {
      name: "Reddit",
      patterns: [
        /^(https?:\/\/)?(www\.|old\.|new\.|np\.)?reddit\.com\/r\/\w+\/comments\/[\w]+/,
        /^(https?:\/\/)?(www\.|old\.|new\.|np\.)?reddit\.com\/comments\/[\w]+/,
        /^(https?:\/\/)?(www\.)?reddit\.com\/video\/[\w]+/,
        /^(https?:\/\/)?(www\.|old\.|new\.|np\.)?reddit\.com\/r\/\w+\/s\/[\w]+/,
        /^(https?:\/\/)?(www\.|old\.|new\.|np\.)?reddit\.com\/gallery\/[\w]+/,
        /^(https?:\/\/)?(v\d+\.|v\.)?redd\.it\/[\w]+/,
      ],
    },
    LINKEDIN: {
      name: "LinkedIn",
      patterns: [
        /^(https?:\/\/)?(www\.)?linkedin\.com\/posts\/[\w.-]+/,
        /^(https?:\/\/)?(www\.)?linkedin\.com\/feed\/update\/urn:li:activity:\d+/,
        /^(https?:\/\/)?(www\.)?linkedin\.com\/feed\/update\/urn:li:share:\d+/,
        /^(https?:\/\/)?(www\.)?linkedin\.com\/video\/[\w.-]+/,
        /^(https?:\/\/)?(www\.)?linkedin\.com\/-watch\?v=[\w.-]+/,
        /^(https?:\/\/)?lnkd\.in\/[\w.-]+/,
      ],
    },
    THREADS: {
      name: "Threads",
      patterns: [
        /^(https?:\/\/)?(www\.)?threads\.(net|com)\/@[\w.-]+\/post\/[A-Za-z0-9_-]+/,
        /^(https?:\/\/)?(www\.)?threads\.(net|com)\/t\/[A-Za-z0-9_-]+/,
        /^(https?:\/\/)?(www\.)?threads\.(net|com)\/[A-Za-z0-9_-]+/,
      ],
    },
    SNAPCHAT: {
      name: "Snapchat",
      patterns: [
        /^(https?:\/\/)?([\w-]+\.)?snapchat\.com\/[@\w./=_-]+/,
      ],
    },
    SHARECHAT: {
      name: "ShareChat",
      patterns: [
        /^(https?:\/\/)?(www\.)?sharechat\.com\/post\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?sharechat\.com\/video\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?sharechat\.com\/share\/[\w-]+/,
      ],
    },
    TIKTOK: {
      name: "TikTok",
      patterns: [
        /^(https?:\/\/)?(www\.)?tiktok\.com\/@[\w.-]+\/video\/\d+/,
        /^(https?:\/\/)?(www\.)?tiktok\.com\/@[\w.-]+\/photo\/\d+/,
        /^(https?:\/\/)?(vm|vt)\.tiktok\.com\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?tiktok\.com\/t\/[\w-]+/,
      ],
    },
    VIMEO: {
      name: "Vimeo",
      patterns: [
        /^(https?:\/\/)?(www\.)?vimeo\.com\/\d+/,
        /^(https?:\/\/)?player\.vimeo\.com\/video\/\d+/,
        /^(https?:\/\/)?(www\.)?vimeo\.com\/channels\/[\w-]+\/\d+/,
        /^(https?:\/\/)?(www\.)?vimeo\.com\/groups\/[\w-]+\/videos\/\d+/,
      ],
    },
    DAILYMOTION: {
      name: "Dailymotion",
      patterns: [
        /^(https?:\/\/)?(www\.)?dailymotion\.com\/video\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?dailymotion\.com\/(?:embed|player)\/video\/[\w-]+/,
        /^(https?:\/\/)?(geo\.)?dailymotion\.com\/(?:embed|player)\.html\?video=[\w-]+/,
        /^(https?:\/\/)?dai\.ly\/[\w-]+/,
      ],
    },
    TWITCH: {
      name: "Twitch",
      patterns: [
        /^(https?:\/\/)?(www\.|m\.)?twitch\.tv\/videos\/\d+/,
        /^(https?:\/\/)?clips\.twitch\.tv\/[\w-]+/,
        /^(https?:\/\/)?(www\.)?twitch\.tv\/[\w]{2,}\/clip\/[\w-]+/,
        /^(https?:\/\/)?player\.twitch\.tv\/\?video=\d+/,
      ],
    },
    BILIBILI: {
      name: "Bilibili",
      patterns: [
        /^(https?:\/\/)?(www\.)?bilibili\.com\/video\/(?:BV|av|bv|AV)[\w]+/,
        /^(https?:\/\/)?b23\.tv\/[\w-]+/,
      ],
    },
    VK: {
      name: "VK",
      patterns: [
        /^(https?:\/\/)?(www\.|m\.)?(vk\.com|vkvideo\.ru|vk\.ru)\/(?:video|clip)-?\d+_\d+/,
        /^(https?:\/\/)?(www\.|m\.)?vk\.com\/video_ext\.php\?[\w=&.%-]*oid=-?\d+[\w=&.%-]*id=\d+/,
        // Audio share links (audio-<owner>_<id>[_<hash>]) — detected so users
        // get a clear "not supported" message instead of "Unsupported platform"
        /^(https?:\/\/)?(www\.|m\.)?(vk\.com|vk\.ru)\/audio-?\d+_\d+/,
      ],
    },
    RUMBLE: {
      name: "Rumble",
      patterns: [
        // IDs are base36 tokens containing at least one digit (v7897ii, vshp03) —
        // the digit lookahead rejects ordinary paths like /volunteer-page.html;
        // slugs may contain dots (e.g. v6wucwy-7.29.25-title.html)
        /^(https?:\/\/)?(www\.|m\.)?rumble\.com\/v(?=[a-z0-9]*\d)[a-z0-9]{3,12}(-[^/]*)?\.html?/i,
        /^(https?:\/\/)?(www\.|m\.)?rumble\.com\/(?:shorts|embed)\/v[\w.-]+/,
      ],
    },
    BLUESKY: {
      name: "Bluesky",
      patterns: [
        /^(https?:\/\/)?bsky\.app\/profile\/[\w.:-]+\/post\/[\w-]+/,
      ],
    },
    LOOM: {
      name: "Loom",
      patterns: [
        /^(https?:\/\/)?(www\.|app\.)?loom\.com\/share\/[a-zA-Z0-9?=&_-]+/,
      ],
    },
    NEWGROUNDS: {
      name: "Newgrounds",
      patterns: [
        /^(https?:\/\/)?(www\.)?newgrounds\.com\/(portal|movies|audio|art)\/view\/(?:[\w-]+\/)?\d+/,
        /^(https?:\/\/)?(www\.)?newgrounds\.com\/audio\/listen\/\d+/,
      ],
    },
    OKRU: {
      name: "Ok.ru",
      patterns: [
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?ok\.ru\/(?:video|videoembed)\/\d+/,
        /^(https?:\/\/)?(www\.|m\.|mobile\.)?odnoklassniki\.ru\/(?:video|videoembed)\/\d+/,
      ],
    },
    RUTUBE: {
      name: "Rutube",
      patterns: [
        /^(https?:\/\/)?(www\.)?rutube\.ru\/video\/[a-f0-9]{32}/,
        /^(https?:\/\/)?(www\.)?rutube\.ru\/video\/[a-z0-9]+/,
      ],
    },
    SOUNDCLOUD: {
      name: "SoundCloud",
      patterns: [
        /^(https?:\/\/)?(www\.|m\.)?soundcloud\.com\/[\w][\w-]*(?:\/[\w][\w-]*)+/,
        /^(https?:\/\/)?on\.soundcloud\.com\/[A-Za-z0-9]+/,
      ],
    },
    STREAMABLE: {
      name: "Streamable",
      patterns: [
        /^(https?:\/\/)?(www\.)?streamable\.com\/[\w-]+/,
      ],
    },
    TUMBLR: {
      name: "Tumblr",
      patterns: [
        /^(https?:\/\/)?[\w-]+\.tumblr\.com\/post\/\d+/,
      ],
    },
  },

  PAGINATION: {
    DEFAULT_PAGE: 1,
    DEFAULT_LIMIT: 20,
    MAX_LIMIT: 100,
  },
};