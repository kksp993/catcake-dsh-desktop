using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using NativeWalker = System.Windows.Automation.TreeWalker;

namespace CatCake;

// DSH rc.3 supplies one CacheRequest per State call. Bind just the two
// navigation functions at build time, not its traversal, snapshots or actions.
// Remove this binding when the Windows provider batches document navigation.
internal sealed class ControlViewNavigation
{
    internal static readonly ControlViewNavigation ControlViewWalker = new();
    private static readonly NativeWalker Native = NativeWalker.ControlViewWalker;
    private readonly ConditionalWeakTable<CacheRequest, Observation> observations = new();

    private sealed class Observation
    {
        // Reference identity avoids UIA equality calls and never matches a
        // replacement control with the same runtime ID in another observation.
        internal readonly ConditionalWeakTable<AutomationElement, Sibling> Siblings = new();
        internal bool ChromiumWindow;
    }

    private sealed record Sibling(AutomationElement? Next);

    private static Observation InspectWindow(AutomationElement root)
    {
        try
        {
            return new() { ChromiumWindow = root.Current.ClassName.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal) };
        }
        catch (Exception error) when (error is ElementNotAvailableException or InvalidOperationException or COMException)
        {
            return new();
        }
    }

    public AutomationElement? GetFirstChild(AutomationElement element, CacheRequest request)
    {
        var observation = observations.GetValue(request, _ => InspectWindow(element));
        if (!observation.ChromiumWindow) return Native.GetFirstChild(element, request);

        var parent = element;
        if (!observation.Siblings.TryGetValue(element, out _))
        {
            if (element.Cached.ControlType != ControlType.Document) return Native.GetFirstChild(element, request);
            // UIA collects the authorized Chromium document in one round trip.
            // Keep full element references so DSH can still invoke a returned ID.
            var document = request.Clone();
            document.TreeScope = TreeScope.Subtree;
            document.TreeFilter = Automation.ControlViewCondition;
            try { parent = element.GetUpdatedCache(document); }
            catch (Exception error) when (error is InvalidOperationException or COMException or NotSupportedException)
            {
                return Native.GetFirstChild(element, request);
            }
        }

        var children = parent.CachedChildren;
        if (children == null || children.Count == 0) return null;
        for (var index = 0; index < children.Count; index++)
        {
            var next = index + 1 < children.Count ? children[index + 1] : null;
            observation.Siblings.Add(children[index], new Sibling(next));
        }
        return children[0];
    }

    public AutomationElement? GetNextSibling(AutomationElement element, CacheRequest request) =>
        observations.TryGetValue(request, out var observation) && observation.Siblings.TryGetValue(element, out var sibling)
            ? sibling.Next : Native.GetNextSibling(element, request);
}
