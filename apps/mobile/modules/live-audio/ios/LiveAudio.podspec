Pod::Spec.new do |s|
  s.name = 'LiveAudio'
  s.version = '1.0.0'
  s.summary = 'Live room audio routing'
  s.description = 'Routes live room audio to the speaker.'
  s.author = 'Terminus'
  s.homepage = 'https://example.com'
  s.license = { :type => 'MIT' }
  s.platforms = { :ios => '15.1' }
  s.source = { :git => '' }
  s.source_files = '**/*.swift'
  s.dependency 'ExpoModulesCore'
end
