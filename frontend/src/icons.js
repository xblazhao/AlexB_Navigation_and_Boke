/** 首页、阅读区和后台共用的 Lucide 图标及默认图形。 */
import { Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Bookmark, BookmarkCheck, BookmarkPlus, CalendarClock, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clapperboard, Clock3, Cloud, CloudDownload, Ellipsis, Eye, EyeOff, FileText, FileUp, Fish, Github, GripVertical, Headphones, House, Languages, LayoutGrid, LibraryBig, Link, LogOut, Mail, Maximize, Menu, MessagesSquare, Minimize, Moon, NotebookPen, PanelsTopLeft, PawPrint, PencilLine, Pin, PinOff, Play, Plus, Radio, RefreshCw, Search, Send, Settings2, ShoppingBag, ShoppingCart, Shuffle, SlidersHorizontal, SquareTerminal, Sun, SunMoon, Timer, Trash2, Trees, TvMinimalPlay, Type, UserRound, Waypoints, X, ContactRound, DatabaseBackup, FolderOpen, ListTree, Megaphone, PanelLeft, ScrollText, ShieldCheck, Tags, UsersRound } from 'lucide';
const icons = {
    Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, BookOpen,
    Bookmark, BookmarkCheck, BookmarkPlus, CalendarClock, CalendarDays, Check, ChevronDown,
    ChevronLeft, ChevronRight, ChevronUp, Clapperboard, Clock3, Cloud, CloudDownload,
    Ellipsis, Eye, EyeOff, FileText, FileUp, Fish, Github,
    GripVertical, Headphones, House, Languages, LayoutGrid, LibraryBig, Link,
    LogOut, Mail, Maximize, Menu, MessagesSquare, Minimize, Moon,
    NotebookPen, PanelsTopLeft, PawPrint, PencilLine, Pin, PinOff, Play,
    Plus, Radio, RefreshCw, Search, Send, Settings2, ShoppingBag,
    ShoppingCart, Shuffle, SlidersHorizontal, SquareTerminal, Sun, SunMoon, Timer,
    Trash2, Trees, TvMinimalPlay, Type, UserRound, Waypoints, X,
    ContactRound, DatabaseBackup, FolderOpen, ListTree, Megaphone, PanelLeft, ScrollText, ShieldCheck, Tags, UsersRound
};
/** 保持模板中可用的图标名称固定，为旧导航中缺失的名称提供后备图形。 */
export function navigationIcon(Vue) {
    return Vue.defineComponent({
        props: { name: { type: String, required: true }, size: Number },
        // setup 在这里返回绘制函数。Vue.h 用标签名、属性和子节点创建 SVG，作用相当于在模板里写图标标签。
        setup: props => () => {
            const [, attrs, children] = icons[props.name] || LayoutGrid;
            const size = props.size || 19;
            return Vue.h('svg', { ...attrs, 'aria-hidden': 'true', width: size, height: size, 'stroke-width': 1.7 }, children?.map(([tag, data]) => Vue.h(tag, data)));
        }
    });
}
