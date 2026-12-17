using System;
using System.Drawing;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("CatCakeCuaFixture")]

// Built into the smoke test's temporary directory, never shipped with CatCake.
internal sealed class CuaWindow : Form
{
    protected override bool ShowWithoutActivation { get { return true; } }

    [STAThread]
    private static void Main(string[] arguments)
    {
        var window = new CuaWindow { Text = arguments[0], Width = 300, Height = 140 };
        // Native styling does not guarantee that a dispatched click fires Click.
        // Leave the center empty in the UIA variant so the same click misses.
        var forceUia = Array.IndexOf(arguments, "--force-uia") >= 0;
        var localChoices = Array.IndexOf(arguments, "--local-choices") >= 0;
        var denseTree = Array.IndexOf(arguments, "--tree-smoke") >= 0;
        var button = new Button { Text = "CUA-Ready", Dock = forceUia ? DockStyle.Bottom : DockStyle.Fill, FlatStyle = FlatStyle.System };
        if (localChoices || Array.IndexOf(arguments, "--local-vision") >= 0)
        {
            // Keep both answers out of the command line, window title and accessibility tree.
            var digits = Console.ReadLine();
            var verifiedDigits = Console.ReadLine();
            window.ClientSize = new Size(560, 420);
            window.FormBorderStyle = FormBorderStyle.FixedSingle;
            window.MaximizeBox = false;
            button.Dock = DockStyle.Top;
            button.Height = forceUia ? 96 : 240;
            var display = new Panel { Dock = DockStyle.Bottom, Height = 180, BackColor = Color.White };
            display.Paint += delegate(object sender, PaintEventArgs paint)
            {
                using (var font = new Font("Arial", 120, FontStyle.Bold, GraphicsUnit.Pixel))
                {
                    TextRenderer.DrawText(paint.Graphics, digits, font, display.ClientRectangle, Color.Black,
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
                }
            };
            button.Click += delegate { digits = verifiedDigits; display.Refresh(); };
            window.Controls.Add(display);
        }
        button.Click += delegate
        {
            button.Text = "CUA-Verified";
            if (localChoices) button.Enabled = false;
        };
        window.Controls.Add(button);
        if (denseTree)
        {
            // Include off-screen rows to distinguish a full read from a preview.
            var list = new ListBox { Dock = DockStyle.Fill };
            list.BeginUpdate();
            for (var index = 0; index < 1300; index++) list.Items.Add("CUA-Row-" + index);
            list.EndUpdate();
            button.Dock = DockStyle.Top;
            window.Controls.Add(list);
            list.BringToFront();
        }
        var timeout = new Timer { Interval = localChoices || denseTree ? 330000 : 60000 };
        timeout.Tick += delegate { window.Close(); };
        timeout.Start();
        window.Shown += delegate { Console.WriteLine("ready"); };
        Application.Run(window);
    }
}
