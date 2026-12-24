package platform

import "testing"

func TestIsIntegratedGPU(t *testing.T) {
	cases := []struct {
		name string
		want bool
	}{
		{"Intel(R) UHD Graphics 770", true},
		{"Intel(R) Iris(R) Xe Graphics", true},
		{"Intel(R) Arc(TM) A770 Graphics", false},
		{"NVIDIA GeForce RTX 2080 Ti", false},
		{"AMD Radeon(TM) Graphics", true},
		{"AMD Radeon 780M Graphics", true},
		{"AMD Radeon RX 7900 XTX", false},
		{"Apple M3 Pro", false},
	}
	for _, c := range cases {
		if got := isIntegratedGPU(c.name); got != c.want {
			t.Errorf("isIntegratedGPU(%q) = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestIsVirtualDisplayDevice(t *testing.T) {
	virtual := []string{
		"Microsoft Basic Display Adapter",
		"OrayIdDDriver Device",
		"VMware SVGA II Adapter",
		"VirtualBox Graphics Adapter",
		"Parsec Virtual Display Adapter",
		"Hyper-V Video",
	}
	for _, name := range virtual {
		if !isVirtualDisplayDevice(name) {
			t.Errorf("isVirtualDisplayDevice(%q) = false, want true", name)
		}
	}
	real := []string{
		"NVIDIA GeForce RTX 2080 Ti",
		"AMD Radeon RX 7900 XTX",
		"Intel(R) UHD Graphics 630",
	}
	for _, name := range real {
		if isVirtualDisplayDevice(name) {
			t.Errorf("isVirtualDisplayDevice(%q) = true, want false", name)
		}
	}
}
