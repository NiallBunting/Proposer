import AppKit
let folder = CommandLine.arguments[1]
for size in [16,32,128,256,512] {
    for factor in [1,2] {
        let pixels = size*factor
        let bitmap = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:pixels,pixelsHigh:pixels,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:bitmap)
        let scale = CGFloat(pixels)/100
        NSGraphicsContext.current!.cgContext.scaleBy(x:scale,y:scale)
        let rect = NSRect(x:7,y:7,width:86,height:86)
        let outline = NSBezierPath(roundedRect:rect,xRadius:20,yRadius:20)
        NSGradient(starting:NSColor(red:0.68,green:0.56,blue:1,alpha:1),ending:NSColor(red:0.35,green:0.16,blue:0.79,alpha:1))!.draw(in:outline,angle:-60)
        NSColor.white.setStroke()
        for y in [62,50,38] {
            let line = NSBezierPath()
            line.lineWidth = 4.8
            line.lineJoinStyle = .round
            line.lineCapStyle = .round
            line.move(to:NSPoint(x:24,y:y))
            line.line(to:NSPoint(x:50,y:y-13))
            line.line(to:NSPoint(x:76,y:y))
            if y==62 { line.line(to:NSPoint(x:50,y:y+13));line.close() }
            line.stroke()
        }
        let file = "icon_\(size)x\(size)" + (factor==1 ? "" : "@2x") + ".png"
        try bitmap.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:folder+"/"+file))
    }
}
